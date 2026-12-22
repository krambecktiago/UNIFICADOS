export const runtime = 'nodejs'

import { NextRequest, NextResponse } from 'next/server'
import * as XLSX from 'xlsx'
import { createClient } from '@/lib/supabase/server'
import { logToolUsage } from '@/lib/supabase/tool-usage'
import { logActivity } from '@/lib/supabase/activity-log'
import { normText, parseBRL } from '@/lib/utils/br-format'
import { fetchRedeSales, getRedeEstablishments } from '@/lib/rede/client'
import { getRedeBrandName } from '@/lib/rede/brands'

function addDaysISO(dateISO: string, days: number): string {
  const d = new Date(`${dateISO}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function formatToBRDate(dateStr?: string): string {
  if (!dateStr) return ''
  const str = String(dateStr).trim()
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(str)) return str
  const match = str.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`
  }
  return str
}

// Autorização às vezes vem com zero à esquerda num arquivo (célula texto) e
// sem no outro (célula número, o Excel descarta o zero) — normaliza os dois
// lados removendo zeros à esquerda antes de comparar, senão o match por
// NSU+Autorização quebra mesmo sendo a mesma autorização.
function normAutorizacao(str: unknown): string {
  return normText(str).replace(/^0+(?=\d)/, '')
}

interface Venda {
  data: string
  valor: number
  modalidade: string
  bandeira: string
  nsu: string
  autorizacao: string
  maquininha: string
  loja: string
  lojaNumero: string
  parcelas: number
}

interface Recibo {
  cliente: string
  recibo: string
  nsu: string
  autorizacao: string
  dataMvto: string
  dataEmissao: string
  valor: number
  loja: string
  parcelas: number
  situacao?: string
}

interface MatchedEntry {
  venda: Venda
  recibo: Recibo
  divergente: boolean
  diferenca: number
  // 'valor': NSU+Autorização batem, mas o valor diverge.
  // 'identificador': valor idêntico, mas NSU+Autorização não batem — provável
  // erro de digitação ao registrar o recibo (ver reconcile()).
  motivo: 'valor' | 'identificador'
  // true quando o número de parcelas do recibo não bate com o da venda,
  // mesmo que valor e NSU/Autorização estejam corretos.
  parcelasDivergentes: boolean
}

// Prefixo numérico do campo "Recibo" (ex: "5/209529") identifica a loja.
// Código 4 não é usado (nenhuma loja com esse número).
const LOJA_MAP: Record<string, string> = {
  '1': 'Matriz',
  '2': 'Indaial',
  '3': 'Diesel',
  '5': 'Blumenau',
  '6': 'Gaspar',
}

// Datas do Excel não têm fuso horário — são um calendário "puro". Ler os
// componentes em UTC (em vez de formatar num fuso real) evita que um horário
// embutido perto da meia-noite empurre a data exibida para o dia errado.
function cellText(v: unknown): string {
  if (v instanceof Date) {
    const dd = String(v.getUTCDate()).padStart(2, '0')
    const mm = String(v.getUTCMonth() + 1).padStart(2, '0')
    return `${dd}/${mm}/${v.getUTCFullYear()}`
  }
  const s = String(v ?? '').trim()
  const brMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/)
  if (brMatch) {
    const [, dd, mm, yyyy] = brMatch
    return `${dd.padStart(2, '0')}/${mm.padStart(2, '0')}/${yyyy}`
  }
  return s
}

// "dd/mm/yyyy" -> "yyyy-mm-dd", para ordenar cronologicamente (comparar a
// string original ordena por dia primeiro, o que fica errado entre meses).
function dateSortKey(dataBR: string): string {
  const [dd, mm, yyyy] = dataBR.split('/')
  return dd && mm && yyyy ? `${yyyy}-${mm}-${dd}` : dataBR
}

function findHeaderRow(rows: unknown[][], mustInclude: string[]): number {
  for (let i = 0; i < Math.min(rows.length, 25); i++) {
    const normed = (rows[i] ?? []).map(c => normText(c))
    if (mustInclude.every(k => normed.some(h => h.includes(k)))) return i
  }
  return -1
}

// O relatório de recibos exporta várias abas auxiliares (listas de filtro:
// "Empresa", "Bandeira", "Cliente"...) antes da aba com os dados reais —
// a aba de dados nem sempre é a primeira, e seu nome varia (é truncado em 31
// caracteres pelo Excel). Por isso não se pode assumir wb.SheetNames[0]: é
// preciso procurar a aba cujo cabeçalho contém as colunas esperadas.
function findDataSheet(wb: XLSX.WorkBook, mustInclude: string[]): { rows: unknown[][]; headerIdx: number } {
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: '' })
    const headerIdx = findHeaderRow(rows, mustInclude)
    if (headerIdx !== -1) return { rows, headerIdx }
  }
  return { rows: [], headerIdx: -1 }
}

function colIndex(headers: string[], keywords: string[], exclude: string[] = []): number {
  return headers.findIndex(h => keywords.every(k => h.includes(k)) && !exclude.some(k => h.includes(k)))
}

// Lê arquivos XLSX ou CSV/TXT.
// Se for CSV/TXT, lê com raw: true para impedir que o SheetJS aplique fuzzynum
// (que confunde vírgula decimal brasileira com separador de milhar americano e multiplica o valor por 100).
function readWorkbook(buffer: Buffer): XLSX.WorkBook {
  const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b
  if (isZip) {
    return XLSX.read(buffer, { type: 'buffer', cellDates: true })
  }
  let text = ''
  try {
    const utf8Decoder = new TextDecoder('utf-8', { fatal: true })
    text = utf8Decoder.decode(buffer)
  } catch {
    const latin1Decoder = new TextDecoder('latin1')
    text = latin1Decoder.decode(buffer)
  }
  return XLSX.read(text, { type: 'string', raw: true })
}

// Relatório "Vendas" da Rede (por maquininha). Máquinas com código iniciando em
// "PV" são PDVs de balcão que não emitem o recibo conferido aqui — só entram na
// conciliação as vendas aprovadas em outras maquininhas (SN/SV/LG...).
function parseVendasXLSX(buffer: Buffer): Venda[] {
  const wb = readWorkbook(buffer)
  const { rows, headerIdx } = findDataSheet(wb, ['NSU', 'AUTORIZ'])
  if (headerIdx === -1) return []
  const headers = (rows[headerIdx] ?? []).map(h => normText(h))

  const idxData = colIndex(headers, ['DATA', 'VENDA'])
  const idxStatus = colIndex(headers, ['STATUS'])
  const idxValor = colIndex(headers, ['VALOR', 'ATUALIZADO'])
  const idxModalidade = colIndex(headers, ['MODALIDADE'])
  const idxBandeira = colIndex(headers, ['BANDEIRA'])
  const idxNsu = colIndex(headers, ['NSU'])
  // "AUTORIZ" sozinho também bate com a coluna "pré-autorizado" (quase sempre "-") — excluir.
  const idxAutorizacao = colIndex(headers, ['AUTORIZ'], ['PRE'])
  const idxMaquininha = colIndex(headers, ['CODIGO', 'MAQUININHA'])
  const idxLoja = colIndex(headers, ['NOME', 'ESTABELECIMENTO'])
  const idxLojaNumero = colIndex(headers, ['NUMERO', 'ESTABELECIMENTO'])
  const idxParcelas = colIndex(headers, ['PARCELA'])

  const results: Venda[] = []
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i]
    if (!row || !row.length) continue
    if (normText(row[idxStatus]) !== 'APROVADA') continue

    const maquininha = String(row[idxMaquininha] ?? '')
    if (maquininha.toUpperCase().startsWith('PV')) continue

    const nsu = normText(row[idxNsu])
    const autorizacao = normAutorizacao(row[idxAutorizacao])
    if (!nsu || !autorizacao) continue

    results.push({
      data: cellText(row[idxData]),
      valor: parseBRL(row[idxValor]),
      modalidade: String(row[idxModalidade] ?? ''),
      bandeira: String(row[idxBandeira] ?? ''),
      nsu,
      autorizacao,
      maquininha,
      loja: String(row[idxLoja] ?? ''),
      lojaNumero: String(row[idxLojaNumero] ?? ''),
      parcelas: parseInt(String(row[idxParcelas] ?? '').replace(/\D/g, ''), 10) || 0,
    })
  }
  return results
}

// Relatório interno "Clientes x Recibos" — um recibo emitido por linha.
function parseRecibosXLSX(buffer: Buffer): { validRecibos: Recibo[]; canceledRecibos: Recibo[] } {
  const wb = readWorkbook(buffer)
  const { rows, headerIdx } = findDataSheet(wb, ['NSU', 'AUTORIZ'])
  if (headerIdx === -1) return { validRecibos: [], canceledRecibos: [] }
  const headers = (rows[headerIdx] ?? []).map(h => normText(h))

  const idxCliente = colIndex(headers, ['CLIENTE'])
  const idxRecibo = colIndex(headers, ['RECIBO'])
  const idxAutorizacao = colIndex(headers, ['AUTORIZ'])
  const idxNsu = colIndex(headers, ['NSU'])
  let idxDataMvto = colIndex(headers, ['DATA', 'MVTO'])
  if (idxDataMvto === -1) idxDataMvto = colIndex(headers, ['DATA', 'ADQUIRENTE'])
  let idxDataEmissao = colIndex(headers, ['DATA', 'EMISS'])
  if (idxDataEmissao === -1) idxDataEmissao = colIndex(headers, ['DATA', 'RECIBO'])
  const idxValor = colIndex(headers, ['VALOR', 'PAGO'])
  const idxParcelas = colIndex(headers, ['PARCELA'])
  let idxSituacao = colIndex(headers, ['SITUAC'])
  if (idxSituacao === -1) {
    idxSituacao = colIndex(headers, ['STATUS'])
  }

  const dataRows = rows.slice(headerIdx + 1).filter(row => row && row.length)

  // Um NSU tipo UUID (ex: "2e19ff80-8fe6-4c7d-9210-95a27599b671") é transação
  // TEF de venda em maquininha PV — essas vendas já são excluídas do lado
  // "vendas" (ver parseVendasXLSX), então nunca teriam par aqui; ignorar para
  // não aparecerem como "recibo sem venda". Checar o formato exato do UUID
  // (e não só "contém letra"), pois NSU digitado errado com prefixo de
  // máquina (ex: "SN112904", "M78517") também foge do padrão numérico da
  // Rede mas é um recibo válido — descartá-lo por engano faz a venda
  // correspondente sumir para "sem recibo" mesmo com o recibo existindo.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

  const validRecibos: Recibo[] = []
  const canceledRecibos: Recibo[] = []

  for (const row of dataRows) {
    const rawSituacao = idxSituacao !== -1 ? String(row[idxSituacao] ?? '').trim() : ''
    const normSit = normText(rawSituacao)
    const isCanceled = normSit.includes('CANCELAD')

    const nsu = normText(row[idxNsu])
    const autorizacao = normAutorizacao(row[idxAutorizacao])
    const recibo = String(row[idxRecibo] ?? '')
    const prefixo = recibo.split('/')[0]?.trim()
    const valor = parseBRL(row[idxValor])

    const item: Recibo = {
      cliente: String(row[idxCliente] ?? ''),
      recibo,
      nsu,
      autorizacao,
      dataMvto: idxDataMvto !== -1 ? cellText(row[idxDataMvto]) : '',
      dataEmissao: idxDataEmissao !== -1 ? cellText(row[idxDataEmissao]) : '',
      valor,
      loja: LOJA_MAP[prefixo] ?? prefixo ?? '',
      parcelas: parseInt(String(row[idxParcelas] ?? '').replace(/\D/g, ''), 10) || 0,
      situacao: rawSituacao || (isCanceled ? 'Cancelado' : ''),
    }

    if (isCanceled) {
      if (UUID_RE.test(String(row[idxNsu] ?? '').trim())) continue
      if (!recibo && valor === 0) continue
      canceledRecibos.push(item)
      continue
    }

    if (!nsu || !autorizacao) continue
    if (UUID_RE.test(String(row[idxNsu] ?? '').trim())) continue

    validRecibos.push(item)
  }
  return { validRecibos, canceledRecibos }
}

function reconcile(vendas: Venda[], recibos: Recibo[]) {
  type RecIndexed = Recibo & { _used: boolean }
  // NSU+Autorização pode se repetir (ex: recibo corrigido/reemitido para o
  // mesmo cartão) — mantém todos os candidatos por chave em vez de sobrescrever,
  // senão um deles some silenciosamente da conciliação.
  const recIdx = new Map<string, RecIndexed[]>()
  for (const r of recibos) {
    const key = `${r.nsu}|${r.autorizacao}`
    const list = recIdx.get(key)
    if (list) list.push({ ...r, _used: false })
    else recIdx.set(key, [{ ...r, _used: false }])
  }

  const matched: MatchedEntry[] = []
  const semChavePorValor: Venda[] = []

  // Fase 1: match exato por NSU + Autorização.
  for (const v of vendas) {
    const candidates = (recIdx.get(`${v.nsu}|${v.autorizacao}`) ?? []).filter(r => !r._used)
    if (candidates.length === 0) {
      semChavePorValor.push(v)
      continue
    }
    // Entre candidatos com a mesma chave, usa o de valor mais próximo da venda.
    const rec = candidates.reduce((a, b) => (Math.abs(a.valor - v.valor) <= Math.abs(b.valor - v.valor) ? a : b))
    rec._used = true
    const diferenca = rec.valor - v.valor
    // Recibo com parcelas em branco (parseado como 0) nunca é válido — todo
    // pagamento no cartão tem ao menos 1 parcela — então sinaliza mesmo que a
    // venda também esteja com parcelas zeradas por algum outro motivo.
    const parcelasDivergentes = v.parcelas !== rec.parcelas || rec.parcelas === 0
    matched.push({
      venda: v,
      recibo: rec,
      divergente: Math.abs(diferenca) > 0.01 || parcelasDivergentes,
      diferenca,
      motivo: 'valor',
      parcelasDivergentes,
    })
  }

  // Fase 2: entre o que sobrou sem NSU+Autorização correspondente, tenta casar
  // pelo valor idêntico — provável erro de digitação do NSU/Autorização ao
  // registrar o recibo. Vai para divergências (revisão manual) em vez de
  // sumir em duas listas soltas sem relação aparente entre si.
  //
  // Quando várias vendas (às vezes de lojas diferentes) têm exatamente o
  // mesmo valor, pegar o primeiro recibo disponível na ordem do arquivo faz
  // uma venda "roubar" o recibo que na verdade pertence a outra, deixando a
  // segunda sem nenhum candidato (vira "sem recibo" indevidamente). Por isso
  // o pareamento dentro de cada grupo de mesmo valor prioriza o par
  // venda-recibo com a data mais próxima, não a ordem de aparição.
  const todosRecibos = [...recIdx.values()].flat()
  const missing: Venda[] = []

  const valorKey = (n: number) => Math.round(n * 100)
  const recibosPorValor = new Map<number, RecIndexed[]>()
  for (const r of todosRecibos) {
    const k = valorKey(r.valor)
    const list = recibosPorValor.get(k)
    if (list) list.push(r)
    else recibosPorValor.set(k, [r])
  }
  const vendasPorValor = new Map<number, Venda[]>()
  for (const v of semChavePorValor) {
    const k = valorKey(v.valor)
    const list = vendasPorValor.get(k)
    if (list) list.push(v)
    else vendasPorValor.set(k, [v])
  }

  const dateDiff = (v: Venda, r: Recibo) =>
    Math.abs(new Date(dateSortKey(r.dataMvto)).getTime() - new Date(dateSortKey(v.data)).getTime())

  for (const [k, vs] of vendasPorValor) {
    const candidates = (recibosPorValor.get(k) ?? []).filter(r => !r._used)
    if (candidates.length === 0) {
      missing.push(...vs)
      continue
    }
    const pairs = vs.flatMap(v => candidates.map(r => ({ v, r, diff: dateDiff(v, r) })))
    pairs.sort((a, b) => a.diff - b.diff)

    const usedVendas = new Set<Venda>()
    for (const { v, r } of pairs) {
      if (usedVendas.has(v) || r._used) continue
      r._used = true
      usedVendas.add(v)
      matched.push({
        venda: v,
        recibo: r,
        divergente: true,
        diferenca: r.valor - v.valor,
        motivo: 'identificador',
        parcelasDivergentes: v.parcelas !== r.parcelas || r.parcelas === 0,
      })
    }
    for (const v of vs) if (!usedVendas.has(v)) missing.push(v)
  }

  const pending = todosRecibos.filter(r => !r._used)

  missing.sort((a, b) => dateSortKey(a.data).localeCompare(dateSortKey(b.data)))
  matched.sort((a, b) => dateSortKey(a.venda.data).localeCompare(dateSortKey(b.venda.data)))
  pending.sort((a, b) => dateSortKey(a.dataMvto).localeCompare(dateSortKey(b.dataMvto)))

  return { matched, missing, pending }
}

export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })

  try {
    const establishments = await getRedeEstablishments()
    return NextResponse.json({ establishments }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    console.error(err)
    return NextResponse.json({ establishments: [] }, { status: 200 })
  }
}

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })

  try {
    const formData = await request.formData()
    const source = (formData.get('source') as string) || (formData.has('vendasFile') ? 'file' : 'api')
    const recibosFile = formData.get('recibosFile') as File
    if (!recibosFile) {
      return NextResponse.json({ error: 'O arquivo de recibos emitidos é obrigatório.' }, { status: 400 })
    }

    let vendas: Venda[] = []
    let apiDiagnostics: {
      totalBruto: number
      aprovadasNaoPv: number
      descartadasStatus: number
      descartadasPv: number
      descartadasForaPeriodo: number
      apiEndDate: string
      porCaptureType: Record<string, number>
    } | undefined

    if (source === 'api') {
      const startDate = formData.get('startDate') as string
      const endDate = (formData.get('endDate') as string) || startDate
      if (!startDate) {
        return NextResponse.json({ error: 'Informe a data para consulta das vendas na API da Rede.' }, { status: 400 })
      }
      const companyNumbers = formData.getAll('companyNumber').map(String).filter(Boolean)

      // A API /merchant-statement/v1/sales da Rede filtra por movementDate,
      // então vendas do fim do dia ou parte das vendas de crédito podem cair
      // com movementDate no dia seguinte. Consultamos até endDate + 2 dias
      // (limitado a hoje) e depois filtramos pelo saleDate exato do período.
      const todayBRT = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10)
      const expandedEnd = addDaysISO(endDate, 2)
      const apiEndDate = expandedEnd > todayBRT ? (todayBRT >= endDate ? todayBRT : endDate) : expandedEnd

      let redeTransactions
      try {
        redeTransactions = await fetchRedeSales(
          startDate,
          apiEndDate,
          companyNumbers.length > 0 ? companyNumbers : undefined
        )
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Falha ao consultar vendas na API da Rede.'
        return NextResponse.json({ error: message }, { status: 502 })
      }

      const establishments = await getRedeEstablishments().catch(() => [])
      const estMap = new Map(establishments.map(e => [e.companyNumber, e.name]))

      // Alinha com o filtro do arquivo manual: considera todas as vendas
      // aprovadas dentro do período de saleDate cujo código de maquininha
      // não comece com "PV" (inclui maquininhas POS e links como LG...).
      let descartadasStatus = 0
      let descartadasPv = 0
      let descartadasForaPeriodo = 0
      const porCaptureType: Record<string, number> = {}

      const posTransactions = redeTransactions.filter(t => {
        const saleDay = String(t.saleDate || t.movementDate || '').trim().slice(0, 10)
        if (saleDay && (saleDay < startDate || saleDay > endDate)) {
          descartadasForaPeriodo++
          return false
        }
        const isApproved = String(t.status ?? '').trim().toUpperCase() === 'APPROVED'
        if (!isApproved) {
          descartadasStatus++
          return false
        }
        const isNotPv = !String(t.device ?? '').trim().toUpperCase().startsWith('PV')
        if (!isNotPv) {
          descartadasPv++
          return false
        }
        const cap = String(t.captureType ?? 'DESCONHECIDO').trim().toUpperCase() || 'DESCONHECIDO'
        porCaptureType[cap] = (porCaptureType[cap] || 0) + 1
        return true
      })

      apiDiagnostics = {
        totalBruto: redeTransactions.length,
        aprovadasNaoPv: posTransactions.length,
        descartadasStatus,
        descartadasPv,
        descartadasForaPeriodo,
        apiEndDate,
        porCaptureType,
      }

      vendas = posTransactions.map(t => {
        const estName = estMap.get(t.merchant?.companyNumber ?? '') || t.merchant?.companyName || t.merchant?.tradeName || ''
        const rawMod = t.modality?.type?.toUpperCase() ?? ''
        const modalidade = rawMod === 'CREDITO' || rawMod === 'CREDIT' ? 'Crédito' :
                           rawMod === 'DEBITO' || rawMod === 'DEBIT' ? 'Débito' :
                           (t.modality?.type || 'Cartão')

        const authRaw = (t.strAuthorizationCode && String(t.strAuthorizationCode).trim()) || t.authorizationCode

        return {
          data: formatToBRDate(t.saleDate || t.movementDate),
          valor: t.amount,
          modalidade,
          bandeira: getRedeBrandName(t.brandCode),
          nsu: normText(t.nsu),
          autorizacao: normAutorizacao(authRaw),
          maquininha: t.device || t.deviceType || 'POS',
          loja: estName,
          lojaNumero: t.merchant?.companyNumber || '',
          parcelas: t.installmentQuantity || 1,
        }
      })
    } else {
      const vendasFile = formData.get('vendasFile') as File
      if (!vendasFile) {
        return NextResponse.json({ error: 'O arquivo de vendas da Rede é obrigatório.' }, { status: 400 })
      }
      vendas = parseVendasXLSX(Buffer.from(await vendasFile.arrayBuffer()))
    }

    const { validRecibos, canceledRecibos } = parseRecibosXLSX(Buffer.from(await recibosFile.arrayBuffer()))
    const { matched, missing, pending } = reconcile(vendas, validRecibos)

    const ok = matched.filter(m => !m.divergente)
    const divergent = matched.filter(m => m.divergente)
    const s = (arr: number[]) => arr.reduce((a, b) => a + b, 0)

    canceledRecibos.sort((a, b) => dateSortKey(a.dataMvto || a.dataEmissao).localeCompare(dateSortKey(b.dataMvto || b.dataEmissao)))

    await logToolUsage(supabase, user.id, 'conciliacao-recibos', source === 'api' ? 1 : 2)
    await logActivity(
      user.id,
      'tool_run',
      source === 'api'
        ? 'Processou a Conciliação de Recibos via API da Rede (apenas POS)'
        : 'Processou a Conciliação de Recibos via arquivo manual'
    )

    return NextResponse.json({
      matched: ok,
      divergent,
      missing,
      pending,
      canceled: canceledRecibos,
      summary: {
        vendasTotal: vendas.length,
        vendasValor: s(vendas.map(v => v.valor)),
        okCount: ok.length,
        okValor: s(ok.map(m => m.venda.valor)),
        divergentCount: divergent.length,
        missingCount: missing.length,
        missingValor: s(missing.map(v => v.valor)),
        pendingCount: pending.length,
        pendingValor: s(pending.map(r => r.valor)),
        canceledCount: canceledRecibos.length,
        canceledValor: s(canceledRecibos.map(r => r.valor)),
      },
      ...(apiDiagnostics ? { apiDiagnostics } : {}),
    })
  } catch (err) {
    console.error(err)
    return NextResponse.json({ error: 'Erro ao processar conciliação.' }, { status: 500 })
  }
}
