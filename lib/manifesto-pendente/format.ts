export interface ManifestoRow {
  EMPRESA: string
  NUMERO_NF: string
  SERIE: string
  VALOR: string
  PESSOA: string
  CNPJ_CPF: string
  AUTORIZACAO: string
  CHAVE_ACESSO: string
  OPERACAO: string
  SITUACAO_XML: string
  SITUACAO: string
}

export interface ManifestoPayload {
  extracted_at?: string
  format?: string
  route?: string
  filename?: string
  columns?: string[]
  row_count?: number
  rows: ManifestoRow[]
}

export interface StoreGroup {
  empresa: string
  totalNotas: number
  totalValor: number
  entradasCount: number
  saidasCount: number
  rows: ManifestoRow[]
}

export function parseValorBR(raw: string | number | undefined): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0
  if (!raw) return 0
  const s = String(raw).trim()
  if (!s) return 0
  const normalized = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s
  const n = Number.parseFloat(normalized)
  return Number.isFinite(n) ? n : 0
}

export function formatBRL(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

export function formatExtractedAt(iso?: string): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function groupByEmpresa(rows: ManifestoRow[]): StoreGroup[] {
  const map = new Map<string, ManifestoRow[]>()
  for (const row of rows) {
    const emp = String(row.EMPRESA ?? '').trim() || 'Sem loja'
    const list = map.get(emp)
    if (list) list.push(row)
    else map.set(emp, [row])
  }

  return Array.from(map.entries())
    .sort(([a], [b]) => {
      const na = Number(a)
      const nb = Number(b)
      if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb
      return a.localeCompare(b, 'pt-BR')
    })
    .map(([empresa, storeRows]) => {
      let totalValor = 0
      let entradasCount = 0
      let saidasCount = 0
      for (const r of storeRows) {
        totalValor += parseValorBR(r.VALOR)
        const op = (r.OPERACAO ?? '').toLowerCase()
        if (op.includes('entrada')) entradasCount++
        else saidasCount++
      }
      return {
        empresa,
        totalNotas: storeRows.length,
        totalValor: Math.round(totalValor * 100) / 100,
        entradasCount,
        saidasCount,
        rows: storeRows,
      }
    })
}

const DISCORD_MAX_LEN = 1900

/**
 * Formata mensagens para o Discord separadas por loja, respeitando o limite
 * de 2.000 caracteres por mensagem do webhook.
 */
export function buildDiscordMessagesByStore(
  payload: ManifestoPayload,
  selectedEmpresa?: string
): { empresa: string; chunks: string[] }[] {
  const groups = groupByEmpresa(payload.rows).filter(
    g => !selectedEmpresa || selectedEmpresa === 'TODAS' || g.empresa === selectedEmpresa
  )
  const extractedLabel = formatExtractedAt(payload.extracted_at)

  return groups.map(group => {
    const header = `**Manifesto Pendente — Loja ${group.empresa}** (${group.totalNotas} ${group.totalNotas === 1 ? 'nota' : 'notas'} | Total: ${formatBRL(group.totalValor)})\n_Extraído em: ${extractedLabel}_`
    const itemLines = group.rows.map(r => {
      const valor = formatBRL(parseValorBR(r.VALOR))
      return `• NF **${r.NUMERO_NF}** (S${r.SERIE}) | ${r.OPERACAO} | **${valor}** | ${r.AUTORIZACAO} | ${r.PESSOA}`
    })

    const chunks: string[] = []
    let current = header

    for (const line of itemLines) {
      const candidate = `${current}\n${line}`
      if (candidate.length > DISCORD_MAX_LEN) {
        chunks.push(current)
        current = `**Manifesto Pendente — Loja ${group.empresa} (cont.)**\n${line}`
      } else {
        current = candidate
      }
    }
    if (current) chunks.push(current)

    return { empresa: group.empresa, chunks }
  })
}
