export interface MpRow {
  data: string
  tipo: string
  movimento: string
  op: string
  valor: number
}

export interface TxtEntry {
  date: string
  lanc: string
  saida: number
  entrada: number
  saldo: number
  hist: string
  category:
    | 'pix'
    | 'tarifaVenda'
    | 'freteVenda'
    | 'duplicata'
    | 'custoDev'
    | 'cancCustoDev'
    | 'extra'
    | 'devCanc'
    | 'tarifaAvulsa'
    | 'baixaCredForn'
    | 'pgtoCred'
    | 'outros'
  op?: string
  envioId?: string
  pgtoDeclared?: number
}

export interface DiscrepancyItem {
  id: string
  categoria: 'Tarifa' | 'Frete' | 'Cross-docking' | 'Devolução' | 'Cancelamento' | 'Outros'
  tipo: 'Valor divergente' | 'Ausente no TXT' | 'Ausente no XLSX'
  operacaoMp: string
  lancamentoTxt?: string
  descricao: string
  valorXlsx: number
  valorTxt: number
  diferenca: number // valorTxt (efeito) - valorXlsx (efeito): negativo = TXT saiu mais / entrou menos
}

export interface CategoryBridgeRow {
  categoria: string
  xlsx: number
  txt: number
  diferenca: number
}

export interface ReconciliationResult {
  resumo: {
    saldoInicialTxt: number | null
    saldoFinalTxt: number | null
    xlsxLinhas: number
    txtLancamentosUnicos: number
    xlsxLiquidoTotal: number
    txtLiquidoTotal: number
    diferencaTotalComDuplicatas: number
    xlsxRecebimentosValidos: number
    txtDuplicatas: number
    diferencaSemDuplicatas: number
    diferencaRealSemCancelamentosDia: number
    cancelamentosMesmoDiaCount: number
    cancelamentosMesmoDiaValor: number
    agrupamentosDetectados: number
  }
  bridge: CategoryBridgeRow[]
  divergencias: DiscrepancyItem[]
  cancelamentosMesmoDia: {
    op: string
    data: string
    recebimento: number
    tarifas: number
    frete: number
  }[]
  agrupamentos: {
    opPrincipal: string
    opsAgrupadas: string[]
    lancamentosTxt: string
    tarifaXlsxTotal: number
    tarifaTxt: number
    freteXlsxTotal: number
    freteTxt: number
  }[]
}

function r2(n: number): number {
  return Math.round(n * 100) / 100
}

function parseBrNum(s: string): number {
  if (!s || !s.trim()) return 0
  return r2(parseFloat(s.trim().replace(/\./g, '').replace(',', '.')) || 0)
}

export function normHeader(cell: unknown): string {
  return String(cell ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim()
}

export function parseMpRowsFromSheet(rawRows: unknown[][]): MpRow[] {
  if (rawRows.length === 0) return []
  let headerIdx = -1
  let cols = { data: 0, tipo: 1, movimento: 2, op: 3, valor: 4 }

  for (let i = 0; i < Math.min(rawRows.length, 20); i++) {
    const row = rawRows[i]
    if (!row) continue
    const norm = row.map(normHeader)
    const data = norm.findIndex(c => c.includes('DATA'))
    const tipo = norm.findIndex(c => c.includes('TIPO DE OPERA'))
    const movimento = norm.findIndex(c => c.includes('NUMERO DO MOVIMENTO') || c.includes('MOVIMENTO'))
    const op = norm.findIndex(c => c.includes('OPERACAO RELACIONADA'))
    const valor = norm.findIndex(c => c === 'VALOR')
    if (tipo !== -1 && op !== -1 && valor !== -1) {
      headerIdx = i
      cols = {
        data: data !== -1 ? data : 0,
        tipo,
        movimento: movimento !== -1 ? movimento : 2,
        op,
        valor,
      }
      break
    }
  }

  if (headerIdx === -1) {
    throw new Error('Cabeçalho do arquivo Mercado Pago (Tipo de operação, Operação relacionada, Valor) não encontrado.')
  }

  const out: MpRow[] = []
  for (let i = headerIdx + 1; i < rawRows.length; i++) {
    const row = rawRows[i]
    if (!row || row.length === 0) continue
    const tipo = String(row[cols.tipo] ?? '').trim()
    const op = String(row[cols.op] ?? '').trim()
    const rawVal = row[cols.valor]
    if (!tipo || !op || rawVal === undefined || rawVal === null || rawVal === '') continue
    const valorNum = typeof rawVal === 'number'
      ? r2(rawVal)
      : r2(parseFloat(String(rawVal).replace(',', '.')) || 0)

    out.push({
      data: String(row[cols.data] ?? '').trim(),
      tipo,
      movimento: String(row[cols.movimento] ?? '').trim(),
      op,
      valor: valorNum,
    })
  }
  return out
}

function isPageHeader(line: string): boolean {
  const t = line.trim()
  if (!t) return true
  if (line.startsWith('====')) return true
  if (line.startsWith('LOJA ')) return true
  if (/^Rela..o de lan.amentos/i.test(t)) return true
  if (t.includes('cheque compensado') || t.includes('cheque n')) return true
  if (line.startsWith(' Emp:') || t.startsWith('Emp:')) return true
  if (/^Data\s+Lan.amento/i.test(t)) return true
  if (/^Total do banco:/i.test(t) || /^Total geral:/i.test(t)) return true
  return false
}

export function parseErpTxt(txtContent: string): {
  entries: TxtEntry[]
  saldoInicial: number | null
  saldoFinal: number | null
} {
  const lines = txtContent.split(/\r?\n/)
  let saldoInicial: number | null = null
  let saldoFinal: number | null = null

  const entriesMap = new Map<string, {
    date: string
    lanc: string
    saida: number
    entrada: number
    saldo: number
    histLines: string[]
  }>()

  let current: {
    date: string
    lanc: string
    saida: number
    entrada: number
    saldo: number
    histLines: string[]
  } | null = null
  let inDuplicatas = false

  for (const line of lines) {
    const siMatch = line.match(/Saldo inicial:\s*([\d.,]+)/)
    if (siMatch && saldoInicial === null) {
      saldoInicial = parseBrNum(siMatch[1])
    }
    const sfMatch = line.match(/Total geral do saldo:\s*([\d.,]+)/) || line.match(/Saldo final:\s*([\d.,]+)/)
    if (sfMatch) {
      saldoFinal = parseBrNum(sfMatch[1])
    }

    if (isPageHeader(line)) continue

    const dateMatch = line.match(/^\s*(\d{2}\/\d{2}\/\d{4})\s+(\d+)\s+(.*)$/)
    if (dateMatch) {
      const date = dateMatch[1]
      const lanc = dateMatch[2]
      const saida = parseBrNum(line.slice(24, 39))
      const entrada = parseBrNum(line.slice(39, 53))
      const saldo = parseBrNum(line.slice(53, 68))
      const hist = line.slice(68).trim()
      inDuplicatas = hist.includes('RECEBIMENTO DUPLICATA')

      if (!entriesMap.has(lanc)) {
        current = { date, lanc, saida, entrada, saldo, histLines: [hist] }
        entriesMap.set(lanc, current)
      } else {
        // Cabeçalho repetido na quebra de página de RECEBIMENTO DUPLICATA
        current = null
      }
      continue
    }

    if (inDuplicatas) {
      if (line.trim().startsWith('C') && line.includes('Duplicata')) continue
      if (/^\s*\d+\s+.+?\s+\S+\.\d+\s+[\d.,]+\s+[\d.,]+\s+[\d.,]+\s*$/.test(line)) {
        continue
      }
    }

    if (current && line.trim()) {
      current.histLines.push(line.trim())
    }
  }

  const entries: TxtEntry[] = []
  let lastTarifaOp: string | undefined

  for (const raw of entriesMap.values()) {
    const fullHist = raw.histLines.join(' ')
    let category: TxtEntry['category'] = 'outros'
    if (fullHist === 'REMESSA SIMPLES' || fullHist === 'TRANSFERENCIA') category = 'pix'
    else if (fullHist.includes('Tarifa Gestão e Intermedicação ML PGTO:') || fullHist.includes('Intermedica') && fullHist.includes('PGTO:')) category = 'tarifaVenda'
    else if (fullHist.startsWith('FRETE S/VENDAS')) category = 'freteVenda'
    else if (fullHist.startsWith('RECEBIMENTO DUPLICATA')) category = 'duplicata'
    else if (/cancelamento custo pela devolu/i.test(fullHist)) category = raw.saida > 0 ? 'pgtoCred' : 'cancCustoDev'
    else if (/custo pela devolu/i.test(fullHist) && raw.saida > 0) category = 'custoDev'
    else if (/entrada dinheiro extra/i.test(fullHist)) category = 'extra'
    else if (fullHist.includes('Devolução Vendas ML') || fullHist.includes('Vendas ML (cancelamento)') || /\bcanc\s+(cross|tarifa)\b/i.test(fullHist)) category = 'devCanc'
    else if (fullHist.includes('BAIXA CREDITO FORNECEDOR')) category = 'baixaCredForn'
    else if (fullHist.startsWith('Tarifa Gest')) category = 'tarifaAvulsa'
    else if (fullHist.includes('PAGAMENTO CREDITO CLIENTE') || fullHist.includes('ADIANTAMENTO FORNECEDOR') || /^\d{6,}$/.test(fullHist)) category = 'pgtoCred'

    const mpMatch =
      fullHist.match(/Mercado Pago:\s*(\d+)/) ||
      fullHist.match(/devolu.{1,3}o\s+(\d{10,})/i) ||
      fullHist.match(/extra\s+(\d{10,})/i) ||
      fullHist.match(/Intermedica.{1,3}o ML\s+(\d{10,})/i) ||
      fullHist.match(/^(\d{10,})$/)

    const envMatch = fullHist.match(/ENVIO:\s*(\d+)/) || fullHist.match(/^FRETE S\/VENDAS\s+(\d{10,})/)
    const pgtoMatch = fullHist.match(/PGTO:\s*R\$\s*([\d.,]+)/)

    const entry: TxtEntry = {
      date: raw.date,
      lanc: raw.lanc,
      saida: raw.saida,
      entrada: raw.entrada,
      saldo: raw.saldo,
      hist: fullHist,
      category,
      op: mpMatch ? mpMatch[1] : undefined,
      envioId: envMatch ? envMatch[1] : undefined,
      pgtoDeclared: pgtoMatch ? parseBrNum(pgtoMatch[1]) : undefined,
    }

    if (category === 'tarifaVenda' && entry.op) {
      lastTarifaOp = entry.op
    } else if (category === 'freteVenda' && !entry.op && fullHist.includes('ENVIO:') && lastTarifaOp) {
      entry.op = lastTarifaOp
    } else if (category !== 'tarifaVenda' && category !== 'freteVenda') {
      lastTarifaOp = undefined
    }

    entries.push(entry)
  }

  return { entries, saldoInicial, saldoFinal }
}

const FEE_TYPES = new Set([
  'Tarifa de processamento',
  'Tarifa por vender no Mercado Livre',
  'Tarifa de financiamento',
  'Custos de parcelamento',
])

export function reconcileMercadoPago(mpRows: MpRow[], txtContent: string): ReconciliationResult {
  const { entries: txtEntries, saldoInicial, saldoFinal } = parseErpTxt(txtContent)

  const xlsxByOp = new Map<string, MpRow[]>()
  for (const r of mpRows) {
    const list = xlsxByOp.get(r.op) ?? []
    list.push(r)
    xlsxByOp.set(r.op, list)
  }

  const txtByOp = new Map<string, TxtEntry[]>()
  for (const e of txtEntries) {
    if (!e.op) continue
    const list = txtByOp.get(e.op) ?? []
    list.push(e)
    txtByOp.set(e.op, list)
  }

  // 1. Identificar vendas canceladas no mesmo dia (efeito líquido = 0 no XLSX e ausentes no TXT)
  // Pode ocorrer na mesma op (Recebimento + Devolução) ou em par (op venda+cancelamentos + op devolução de mesmo valor)
  const canceladasMesmoDiaOps = new Set<string>()
  const cancelamentosMesmoDia: ReconciliationResult['cancelamentosMesmoDia'] = []

  const soloDevs = [...xlsxByOp.entries()]
    .filter(([op, list]) => !txtByOp.has(op) && list.length === 1 && list[0].tipo.startsWith('Devolução'))
    .map(([op, list]) => ({ op, val: r2(-list[0].valor), used: false }))

  for (const [op, list] of xlsxByOp.entries()) {
    if (txtByOp.has(op)) continue
    const hasRec = list.some(x => x.tipo === 'Recebimento')
    if (!hasRec) continue

    const hasDev = list.some(x => x.tipo.startsWith('Devolução'))
    const net = r2(list.reduce((a, b) => a + b.valor, 0))
    const recVal = r2(list.filter(x => x.tipo === 'Recebimento' || x.tipo === 'Recebimento pelo desconto da sua contraparte' || x.tipo === 'Desconto para a sua contraparte').reduce((a, b) => a + b.valor, 0))
    const feeVal = r2(-list.filter(x => FEE_TYPES.has(x.tipo)).reduce((a, b) => a + b.valor, 0))
    const freteVal = r2(-list.filter(x => x.tipo === 'Reembolso do frete').reduce((a, b) => a + b.valor, 0))

    if (hasDev && Math.abs(net) < 0.01) {
      canceladasMesmoDiaOps.add(op)
      cancelamentosMesmoDia.push({ op, data: list[0].data, recebimento: recVal, tarifas: feeVal, frete: freteVal })
    } else if (!hasDev && list.some(x => x.tipo.startsWith('Cancelamento'))) {
      const pair = soloDevs.find(d => !d.used && Math.abs(d.val - recVal) < 0.01)
      if (pair && Math.abs(r2(net - recVal)) < 0.01) {
        pair.used = true
        canceladasMesmoDiaOps.add(op)
        canceladasMesmoDiaOps.add(pair.op)
        cancelamentosMesmoDia.push({ op: `${op} / ${pair.op}`, data: list[0].data, recebimento: recVal, tarifas: feeVal, frete: freteVal })
      }
    }
  }

  // 2. Conciliação de Tarifas e Fretes por Operação (detectando agrupamentos 2:1 / 3:1)
  const divergencias: DiscrepancyItem[] = []
  const agrupamentos: ReconciliationResult['agrupamentos'] = []

  const saleOps = [...xlsxByOp.entries()]
    .filter(([op, list]) => list.some(x => x.tipo === 'Recebimento') && !canceladasMesmoDiaOps.has(op))
    .map(([op, list]) => ({
      op,
      data: list[0].data,
      feeXlsx: r2(-list.filter(x => FEE_TYPES.has(x.tipo)).reduce((a, b) => a + b.valor, 0)),
      freteXlsx: r2(-list.filter(x => x.tipo === 'Reembolso do frete').reduce((a, b) => a + b.valor, 0)),
    }))

  const missingFeeOps = saleOps.filter(s => s.feeXlsx > 0 && !(txtByOp.get(s.op)?.some(e => e.category === 'tarifaVenda')))
  const excessTxtOps = saleOps
    .map(s => {
      const tFees = r2((txtByOp.get(s.op) ?? []).filter(e => e.category === 'tarifaVenda').reduce((a, b) => a + b.saida, 0))
      return { ...s, feeTxt: tFees, excess: r2(tFees - s.feeXlsx) }
    })
    .filter(s => s.excess > 0.005)

  const groupedOpSet = new Set<string>()

  for (const exc of excessTxtOps) {
    // Tenta casar o excesso com 1 ou 2 operações sem tarifa no TXT
    let matchedSubs: typeof missingFeeOps = []
    const single = missingFeeOps.find(m => !groupedOpSet.has(m.op) && Math.abs(m.feeXlsx - exc.excess) < 0.005)
    if (single) {
      matchedSubs = [single]
    } else {
      for (let i = 0; i < missingFeeOps.length && matchedSubs.length === 0; i++) {
        if (groupedOpSet.has(missingFeeOps[i].op)) continue
        for (let j = i + 1; j < missingFeeOps.length; j++) {
          if (groupedOpSet.has(missingFeeOps[j].op)) continue
          if (Math.abs(r2(missingFeeOps[i].feeXlsx + missingFeeOps[j].feeXlsx) - exc.excess) < 0.005) {
            matchedSubs = [missingFeeOps[i], missingFeeOps[j]]
            break
          }
        }
      }
    }

    if (matchedSubs.length > 0) {
      groupedOpSet.add(exc.op)
      matchedSubs.forEach(m => groupedOpSet.add(m.op))
      const tEntries = txtByOp.get(exc.op) ?? []
      const txtFrete = r2(tEntries.filter(e => e.category === 'freteVenda').reduce((a, b) => a + b.saida, 0))
      const xlsxFreteTotal = r2(exc.freteXlsx + matchedSubs.reduce((a, b) => a + b.freteXlsx, 0))
      agrupamentos.push({
        opPrincipal: exc.op,
        opsAgrupadas: matchedSubs.map(m => m.op),
        lancamentosTxt: tEntries.filter(e => e.category === 'tarifaVenda').map(e => e.lanc).join(', '),
        tarifaXlsxTotal: r2(exc.feeXlsx + matchedSubs.reduce((a, b) => a + b.feeXlsx, 0)),
        tarifaTxt: exc.feeTxt,
        freteXlsxTotal: xlsxFreteTotal,
        freteTxt: txtFrete,
      })
    } else {
      const tEntries = txtByOp.get(exc.op) ?? []
      divergencias.push({
        id: `fee-diff-${exc.op}`,
        categoria: 'Tarifa',
        tipo: 'Valor divergente',
        operacaoMp: exc.op,
        lancamentoTxt: tEntries.filter(e => e.category === 'tarifaVenda').map(e => e.lanc).join(', '),
        descricao: `Tarifa de venda diferente na operação ${exc.op}`,
        valorXlsx: -exc.feeXlsx,
        valorTxt: -exc.feeTxt,
        diferenca: r2(-exc.feeTxt - (-exc.feeXlsx)),
      })
    }
  }

  // Tarifas faltantes no TXT que não foram agrupadas
  for (const m of missingFeeOps) {
    if (groupedOpSet.has(m.op)) continue
    divergencias.push({
      id: `fee-miss-${m.op}`,
      categoria: 'Tarifa',
      tipo: 'Ausente no TXT',
      operacaoMp: m.op,
      descricao: `Tarifa da venda ${m.op} (${m.data}) não lançada no TXT`,
      valorXlsx: -m.feeXlsx,
      valorTxt: 0,
      diferenca: r2(0 - (-m.feeXlsx)),
    })
  }

  // Fretes por operação (ignorando as já validadas em agrupamentos onde frete bateu, e considerando cross-docking por envioId)
  const crossRows = mpRows.filter(r => r.tipo === 'Custo de envio por cross-docking')
  const txtFreteByEnvio = new Map<string, TxtEntry>()
  for (const e of txtEntries) {
    if (e.category === 'freteVenda' && e.envioId) {
      txtFreteByEnvio.set(e.envioId, e)
    }
  }
  const matchedCrossEnvios = new Set<string>()
  for (const cr of crossRows) {
    const matchTxt = txtFreteByEnvio.get(cr.op)
    if (matchTxt) {
      matchedCrossEnvios.add(cr.op)
      if (Math.abs(matchTxt.saida - r2(-cr.valor)) > 0.005) {
        divergencias.push({
          id: `cross-diff-${cr.op}`,
          categoria: 'Cross-docking',
          tipo: 'Valor divergente',
          operacaoMp: cr.op,
          lancamentoTxt: matchTxt.lanc,
          descricao: `Cross-docking envio ${cr.op} com valor divergente`,
          valorXlsx: cr.valor,
          valorTxt: -matchTxt.saida,
          diferenca: r2(-matchTxt.saida - cr.valor),
        })
      }
    } else {
      divergencias.push({
        id: `cross-miss-${cr.op}`,
        categoria: 'Cross-docking',
        tipo: 'Ausente no TXT',
        operacaoMp: cr.op,
        descricao: `Custo de envio por cross-docking ${cr.op} (${cr.data}) ausente no TXT`,
        valorXlsx: cr.valor,
        valorTxt: 0,
        diferenca: r2(0 - cr.valor),
      })
    }
  }

  // Fretes de venda
  const groupedSubsSet = new Set(agrupamentos.flatMap(a => a.opsAgrupadas))
  for (const s of saleOps) {
    if (groupedSubsSet.has(s.op)) continue
    const tFretes = (txtByOp.get(s.op) ?? []).filter(e => e.category === 'freteVenda' && !(e.envioId && matchedCrossEnvios.has(e.envioId)))
    const txtFreteVal = r2(tFretes.reduce((a, b) => a + b.saida, 0))
    const agr = agrupamentos.find(a => a.opPrincipal === s.op)
    const expectedFrete = agr ? agr.freteXlsxTotal : s.freteXlsx

    if (expectedFrete > 0 && txtFreteVal === 0) {
      divergencias.push({
        id: `frete-miss-${s.op}`,
        categoria: 'Frete',
        tipo: 'Ausente no TXT',
        operacaoMp: s.op,
        descricao: `Frete da venda ${s.op} (${s.data}) não lançado no TXT`,
        valorXlsx: -expectedFrete,
        valorTxt: 0,
        diferenca: expectedFrete,
      })
    } else if (Math.abs(txtFreteVal - expectedFrete) > 0.005) {
      divergencias.push({
        id: `frete-diff-${s.op}`,
        categoria: 'Frete',
        tipo: 'Valor divergente',
        operacaoMp: s.op,
        lancamentoTxt: tFretes.map(e => e.lanc).join(', '),
        descricao: `Frete divergente na operação ${s.op} (${tFretes.map(e => e.envioId ?? '').filter(Boolean).join(', ')})`,
        valorXlsx: -expectedFrete,
        valorTxt: -txtFreteVal,
        diferenca: r2(-txtFreteVal - (-expectedFrete)),
      })
    }
  }

  // 3. Conciliação de Devoluções (abatendo Cancelamento de custo por absorção da tarifa parcelamento)
  const devOps: { op: string; data: string; val: number }[] = []
  for (const [op, list] of xlsxByOp.entries()) {
    if (canceladasMesmoDiaOps.has(op)) continue
    const devRows = list.filter(x => x.tipo === 'Devolução por Compra Garantida' || x.tipo === 'Devolução de recebimento')
    if (devRows.length === 0) continue
    const devBruto = devRows.reduce((a, b) => a + b.valor, 0)
    const absParcel = list.filter(x => x.tipo === 'Cancelamento de custo por absorção da tarifa parcelamento').reduce((a, b) => a + b.valor, 0)
    devOps.push({ op, data: devRows[0].data, val: r2(-(devBruto + absParcel)) })
  }

  const txtDevPool = txtEntries
    .filter(e => e.category === 'pgtoCred')
    .map(e => ({ ...e, used: false }))

  // Também casa Pagamento avulso (-125.00) contra saída txtDevPool se houver match exato
  const pagamentoRows = mpRows.filter(r => r.tipo === 'Pagamento')
  for (const pg of pagamentoRows) {
    const idx = txtDevPool.findIndex(t => !t.used && Math.abs(t.saida - r2(-pg.valor)) < 0.005)
    if (idx >= 0) txtDevPool[idx].used = true
  }

  const unmatchedXlsxDevs: typeof devOps = []
  for (const d of devOps) {
    const idx = txtDevPool.findIndex(t => !t.used && Math.abs(t.saida - d.val) < 0.005)
    if (idx >= 0) {
      txtDevPool[idx].used = true
    } else {
      unmatchedXlsxDevs.push(d)
    }
  }

  // Tenta parear diferenças de centavos (até R$ 0,10) entre devoluções sobrando
  const stillUnmatchedXlsxDevs: typeof devOps = []
  for (const d of unmatchedXlsxDevs) {
    const idx = txtDevPool.findIndex(t => !t.used && Math.abs(t.saida - d.val) <= 0.10)
    if (idx >= 0) {
      const td = txtDevPool[idx]
      td.used = true
      divergencias.push({
        id: `dev-cent-${d.op}`,
        categoria: 'Devolução',
        tipo: 'Valor divergente',
        operacaoMp: d.op,
        lancamentoTxt: td.lanc,
        descricao: `${td.hist} vs op. ${d.op}`,
        valorXlsx: -d.val,
        valorTxt: -td.saida,
        diferenca: r2(-td.saida - (-d.val)),
      })
    } else {
      stillUnmatchedXlsxDevs.push(d)
    }
  }

  for (const d of stillUnmatchedXlsxDevs) {
    divergencias.push({
      id: `dev-miss-${d.op}`,
      categoria: 'Devolução',
      tipo: 'Ausente no TXT',
      operacaoMp: d.op,
      descricao: `Devolução op. ${d.op} (${d.data}) ausente no TXT (possível outro dia)`,
      valorXlsx: -d.val,
      valorTxt: 0,
      diferenca: d.val,
    })
  }

  for (const td of txtDevPool.filter(t => !t.used)) {
    divergencias.push({
      id: `dev-extra-${td.lanc}`,
      categoria: 'Devolução',
      tipo: 'Ausente no XLSX',
      operacaoMp: '-',
      lancamentoTxt: td.lanc,
      descricao: `${td.hist} no TXT sem par no XLSX`,
      valorXlsx: 0,
      valorTxt: -td.saida,
      diferenca: -td.saida,
    })
  }

  // 4. Montagem do Bridge por Categoria (excluindo cancelamentos do mesmo dia do XLSX)
  const validRows = mpRows.filter(r => !canceladasMesmoDiaOps.has(r.op))

  const sumXlsx = (pred: (r: MpRow) => boolean) => r2(validRows.filter(pred).reduce((a, b) => a + b.valor, 0))
  const sumTxt = (pred: (e: TxtEntry) => boolean) => r2(txtEntries.filter(pred).reduce((a, b) => a + b.entrada - b.saida, 0))

  const xlsxRecebimentos = sumXlsx(r => r.tipo === 'Recebimento' || r.tipo === 'Recebimento pelo desconto da sua contraparte' || r.tipo === 'Desconto para a sua contraparte')
  const txtDuplicatas = sumTxt(e => e.category === 'duplicata')

  const bridge: CategoryBridgeRow[] = [
    {
      categoria: 'Transferências Pix',
      xlsx: sumXlsx(r => r.tipo === 'Transferência via Pix'),
      txt: sumTxt(e => e.category === 'pix'),
      diferenca: 0,
    },
    {
      categoria: 'Tarifas de venda',
      xlsx: sumXlsx(r => FEE_TYPES.has(r.tipo)),
      txt: sumTxt(e => e.category === 'tarifaVenda' || e.category === 'tarifaAvulsa'),
      diferenca: 0,
    },
    {
      categoria: 'Fretes + Cross-docking',
      xlsx: sumXlsx(r => r.tipo === 'Reembolso do frete' || r.tipo === 'Custo de envio por cross-docking'),
      txt: sumTxt(e => e.category === 'freteVenda'),
      diferenca: 0,
    },
    {
      categoria: 'Custo pela devolução',
      xlsx: sumXlsx(r => r.tipo === 'Custo pela devolução'),
      txt: sumTxt(e => e.category === 'custoDev'),
      diferenca: 0,
    },
    {
      categoria: 'Cancelamento custo devolução',
      xlsx: sumXlsx(r => r.tipo === 'Cancelamento de custo pela devolução'),
      txt: sumTxt(e => e.category === 'cancCustoDev'),
      diferenca: 0,
    },
    {
      categoria: 'Devoluções (líquido absorção)',
      xlsx: sumXlsx(r => r.tipo === 'Devolução por Compra Garantida' || r.tipo === 'Devolução de recebimento' || r.tipo === 'Cancelamento de custo por absorção da tarifa parcelamento'),
      txt: sumTxt(e => e.category === 'pgtoCred' && !pagamentoRows.some(p => Math.abs(e.saida - r2(-p.valor)) < 0.005)),
      diferenca: 0,
    },
    {
      categoria: 'Estornos de taxas/fretes',
      xlsx: sumXlsx(r => r.tipo.startsWith('Cancelamento') && r.tipo !== 'Cancelamento de custo por absorção da tarifa parcelamento' && r.tipo !== 'Cancelamento de custo pela devolução' && r.tipo !== 'Cancelamento de devolução por Compra Garantida'),
      txt: sumTxt(e => e.category === 'devCanc'),
      diferenca: 0,
    },
    {
      categoria: 'Outros (Extra / Pagamento / Estorno Dev.)',
      xlsx: sumXlsx(r => r.tipo === 'Entrada de dinheiro extra' || r.tipo === 'Pagamento' || r.tipo === 'Cancelamento de devolução por Compra Garantida'),
      txt: sumTxt(e => e.category === 'extra' || e.category === 'baixaCredForn' || (e.category === 'pgtoCred' && pagamentoRows.some(p => Math.abs(e.saida - r2(-p.valor)) < 0.005))),
      diferenca: 0,
    },
  ]

  for (const row of bridge) {
    row.diferenca = r2(row.txt - row.xlsx)
  }

  const xlsxLiquidoTotal = r2(mpRows.reduce((a, b) => a + b.valor, 0))
  const txtLiquidoTotal = r2(txtEntries.reduce((a, b) => a + b.entrada - b.saida, 0))
  const xlsxSemDupl = r2(bridge.reduce((a, b) => a + b.xlsx, 0))
  const txtSemDupl = r2(bridge.reduce((a, b) => a + b.txt, 0))

  return {
    resumo: {
      saldoInicialTxt: saldoInicial,
      saldoFinalTxt: saldoFinal,
      xlsxLinhas: mpRows.length,
      txtLancamentosUnicos: txtEntries.length,
      xlsxLiquidoTotal,
      txtLiquidoTotal,
      diferencaTotalComDuplicatas: r2(txtLiquidoTotal - xlsxLiquidoTotal),
      xlsxRecebimentosValidos: xlsxRecebimentos,
      txtDuplicatas,
      diferencaSemDuplicatas: r2((txtLiquidoTotal - txtDuplicatas) - (xlsxLiquidoTotal - xlsxRecebimentos)),
      diferencaRealSemCancelamentosDia: r2(txtSemDupl - xlsxSemDupl),
      cancelamentosMesmoDiaCount: cancelamentosMesmoDia.length,
      cancelamentosMesmoDiaValor: r2(cancelamentosMesmoDia.reduce((a, b) => a + b.recebimento, 0)),
      agrupamentosDetectados: agrupamentos.length,
    },
    bridge,
    divergencias,
    cancelamentosMesmoDia,
    agrupamentos,
  }
}
