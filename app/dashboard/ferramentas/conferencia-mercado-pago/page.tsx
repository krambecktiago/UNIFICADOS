'use client'

import { useState, useRef } from 'react'
import { PageHeader } from '@/components/ui/page-header'
import { Card, TableCard } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { KpiCard } from '@/components/ui/kpi-card'
import { FileInput } from '@/components/ui/file-input'
import { Tabs, TabPanel, type TabDef } from '@/components/ui/tabs'
import {
  TH_CLASS as thClass,
  TH_RIGHT_CLASS as thRight,
  TD_CLASS as tdClass,
  TD_RIGHT_CLASS as tdRight,
} from '@/components/ui/table'
import type { ReconciliationResult, DiscrepancyItem } from '@/lib/mercado-pago/reconcile'

type Tab = 'div' | 'bridge' | 'agr' | 'canc' | 'texto'

function fmtBRL(v: number) {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

function exportDivergenciasCSV(items: DiscrepancyItem[]) {
  const rows = ['\uFEFFCategoria;Tipo;Operação MP;Lançamento TXT;Descrição;Valor XLSX (R$);Valor TXT (R$);Diferença (R$)']
  for (const d of items) {
    rows.push(
      [
        d.categoria,
        d.tipo,
        d.operacaoMp,
        d.lancamentoTxt ?? '-',
        d.descricao.replace(/;/g, ','),
        d.valorXlsx.toFixed(2).replace('.', ','),
        d.valorTxt.toFixed(2).replace('.', ','),
        d.diferenca.toFixed(2).replace('.', ','),
      ].join(';')
    )
  }
  const blob = new Blob([rows.join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `Conferencia_MercadoPago_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.csv`
  a.click()
}

function buildPlainTextReport(result: ReconciliationResult): string {
  const { resumo, divergencias, bridge } = result
  const lines: string[] = [
    'RELATÓRIO FINAL - CONFERÊNCIA MERCADO PAGO',
    '',
    '1. RESUMO GERAL',
  ]

  if (resumo.saldoInicialTxt !== null) {
    lines.push(`- Saldo inicial (TXT): ${fmtBRL(resumo.saldoInicialTxt)}`)
  }
  if (resumo.saldoFinalTxt !== null) {
    lines.push(`- Saldo final (TXT): ${fmtBRL(resumo.saldoFinalTxt)}`)
  }
  lines.push(
    `- Linhas analisadas no Mercado Pago (XLSX): ${resumo.xlsxLinhas}`,
    `- Lançamentos únicos no ERP (TXT): ${resumo.txtLancamentosUnicos}`,
    `- Movimentação líquida MP (XLSX): ${fmtBRL(resumo.xlsxLiquidoTotal)}`,
    `- Movimentação líquida ERP (TXT): ${fmtBRL(resumo.txtLiquidoTotal)}`,
    `- Baixas de duplicatas no TXT: ${fmtBRL(resumo.txtDuplicatas)} (MP recebimentos válidos: ${fmtBRL(resumo.xlsxRecebimentosValidos)})`,
    `- Diferença real (desconsiderando duplicatas): ${fmtBRL(resumo.diferencaRealSemCancelamentosDia)}`,
    `- Agrupamentos detectados (2:1 / 3:1): ${resumo.agrupamentosDetectados}`,
    `- Cancelamentos no mesmo dia: ${resumo.cancelamentosMesmoDiaCount} operações (${fmtBRL(resumo.cancelamentosMesmoDiaValor)})`,
    '',
    `2. DIVERGÊNCIAS IDENTIFICADAS (${divergencias.length})`
  )

  if (divergencias.length === 0) {
    lines.push('- Nenhuma divergência encontrada! Todos os lançamentos bateram no centavo.')
  } else {
    const positivas = divergencias.filter(d => d.diferenca > 0)
    const negativas = divergencias.filter(d => d.diferenca < 0)

    if (positivas.length > 0) {
      const subPos = positivas.reduce((acc, d) => acc + d.diferenca, 0)
      lines.push('', `Saídas ausentes ou lançadas a menor no TXT (+${fmtBRL(subPos)}):`)
      for (const d of positivas) {
        const ref = d.lancamentoTxt ? `Lanç. ${d.lancamentoTxt} (Op. ${d.operacaoMp})` : `Op. ${d.operacaoMp}`
        lines.push(`- ${d.categoria} (${d.tipo}) | ${ref}: ${fmtBRL(d.diferenca)} (MP: ${fmtBRL(d.valorXlsx)} | TXT: ${fmtBRL(d.valorTxt)})`)
      }
    }

    if (negativas.length > 0) {
      const subNeg = negativas.reduce((acc, d) => acc + d.diferenca, 0)
      lines.push('', `Saídas a maior no TXT / diferenças de centavos (${fmtBRL(subNeg)}):`)
      for (const d of negativas) {
        const ref = d.lancamentoTxt ? `Lanç. ${d.lancamentoTxt} (Op. ${d.operacaoMp})` : `Op. ${d.operacaoMp}`
        lines.push(`- ${d.categoria} (${d.tipo}) | ${ref}: ${fmtBRL(d.diferenca)} (MP: ${fmtBRL(d.valorXlsx)} | TXT: ${fmtBRL(d.valorTxt)})`)
      }
    }
  }

  lines.push('', '3. RESUMO POR CATEGORIA (TXT - XLSX)')
  for (const row of bridge) {
    lines.push(`- ${row.categoria}: MP ${fmtBRL(row.xlsx)} | TXT ${fmtBRL(row.txt)} | Dif: ${fmtBRL(row.diferenca)}`)
  }

  return lines.join('\n')
}

export default function ConferenciaMercadoPagoPage() {
  const [mpFile, setMpFile] = useState<File | null>(null)
  const [txtFile, setTxtFile] = useState<File | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ReconciliationResult | null>(null)
  const [activeTab, setActiveTab] = useState<Tab>('div')
  const [copied, setCopied] = useState(false)
  const mpInputRef = useRef<HTMLInputElement>(null)
  const txtInputRef = useRef<HTMLInputElement>(null)

  async function handleCompare() {
    if (!mpFile || !txtFile) return
    setLoading(true)
    setError(null)
    try {
      const form = new FormData()
      form.append('mpFile', mpFile)
      form.append('txtFile', txtFile)
      const res = await fetch('/api/ferramentas/conferencia-mercado-pago', {
        method: 'POST',
        body: form,
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? 'Erro ao processar os arquivos.')
      } else {
        setResult(data as ReconciliationResult)
        setActiveTab('div')
      }
    } catch {
      setError('Falha de comunicação com o servidor.')
    } finally {
      setLoading(false)
    }
  }

  function handleReset() {
    setMpFile(null)
    setTxtFile(null)
    setResult(null)
    setError(null)
    if (mpInputRef.current) mpInputRef.current.value = ''
    if (txtInputRef.current) txtInputRef.current.value = ''
  }

  const tabs: TabDef<Tab>[] = result
    ? [
        { key: 'div', label: 'Divergências', count: result.divergencias.length, border: 'border-red-500', text: 'text-red-600 dark:text-red-400' },
        { key: 'bridge', label: 'Resumo por Categoria', count: result.bridge.length, border: 'border-sky-600', text: 'text-sky-600 dark:text-sky-400' },
        { key: 'agr', label: 'Agrupamentos (2:1 / 3:1)', count: result.agrupamentos.length, border: 'border-blue-600', text: 'text-blue-600 dark:text-blue-400' },
        { key: 'canc', label: 'Cancelados no dia', count: result.cancelamentosMesmoDia.length, border: 'border-gray-500', text: 'text-gray-700 dark:text-gray-300' },
        { key: 'texto', label: 'Relatório (Texto)', border: 'border-emerald-600', text: 'text-emerald-600 dark:text-emerald-400' },
      ]
    : []

  const textReport = result ? buildPlainTextReport(result) : ''

  async function handleCopyReport() {
    if (!textReport) return
    await navigator.clipboard.writeText(textReport)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="min-h-screen">
      <PageHeader
        title="Conferência Mercado Pago"
        subtitle="Cruza extrato Mercado Pago (XLSX/CSV) com relatório ERP (TXT), desconsiderando duplicatas, agrupamentos e cancelamentos do mesmo dia"
      />

      <div className="p-8 max-w-7xl mx-auto space-y-6">
        <Card>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FileInput
              ref={mpInputRef}
              label="Extrato Mercado Pago (XLSX ou CSV)"
              accept=".xlsx,.xls,.csv"
              file={mpFile}
              onChange={setMpFile}
              onClear={() => {
                setMpFile(null)
                if (mpInputRef.current) mpInputRef.current.value = ''
              }}
            />
            <FileInput
              ref={txtInputRef}
              label="Relatório do ERP (TXT)"
              accept=".txt"
              file={txtFile}
              onChange={setTxtFile}
              onClear={() => {
                setTxtFile(null)
                if (txtInputRef.current) txtInputRef.current.value = ''
              }}
            />
          </div>

          {error && (
            <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
              {error}
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button
              onClick={handleCompare}
              disabled={!mpFile || !txtFile}
              loading={loading}
            >
              {loading ? 'Analisando...' : 'Conferir Lançamentos'}
            </Button>
            {(mpFile || txtFile || result) && (
              <Button variant="secondary" onClick={handleReset}>
                Limpar
              </Button>
            )}
          </div>
        </Card>

        {result && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <KpiCard
                label="Diferença Real (sem Duplicatas)"
                value={result.resumo.diferencaRealSemCancelamentosDia}
                format={fmtBRL}
                accent={Math.abs(result.resumo.diferencaRealSemCancelamentosDia) < 0.01 ? '#059669' : '#d97706'}
                sub={`Com duplicatas: ${fmtBRL(result.resumo.diferencaTotalComDuplicatas)}`}
              />
              <KpiCard
                label="Divergências Encontradas"
                value={result.divergencias.length}
                accent={result.divergencias.length === 0 ? '#059669' : '#dc2626'}
                sub={`${result.resumo.xlsxLinhas} linhas XLSX · ${result.resumo.txtLancamentosUnicos} lanç. TXT`}
              />
              <KpiCard
                label="Agrupamentos Validados"
                value={result.resumo.agrupamentosDetectados}
                accent="#0284c7"
                sub="2 ou 3 lanç. XLSX em 1 no TXT"
              />
              <KpiCard
                label="Cancelados no Mesmo Dia"
                value={result.resumo.cancelamentosMesmoDiaCount}
                accent="#64748b"
                sub={`Efeito líquido R$ 0,00 (${fmtBRL(result.resumo.cancelamentosMesmoDiaValor)})`}
              />
            </div>

            <Card>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500 dark:text-gray-400">
                <span>
                  Recebimentos XLSX: <strong className="text-gray-800 dark:text-gray-200">{fmtBRL(result.resumo.xlsxRecebimentosValidos)}</strong>
                  {' · '}
                  Baixa Duplicatas TXT: <strong className="text-gray-800 dark:text-gray-200">{fmtBRL(result.resumo.txtDuplicatas)}</strong>
                  {' (desconsiderados da diferença real)'}
                </span>
                {result.resumo.saldoFinalTxt !== null && (
                  <span>
                    Saldo Inicial TXT: <strong>{fmtBRL(result.resumo.saldoInicialTxt ?? 0)}</strong>
                    {' → '}
                    Saldo Final TXT: <strong>{fmtBRL(result.resumo.saldoFinalTxt)}</strong>
                  </span>
                )}
              </div>
            </Card>

            <TableCard>
              <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />

              {activeTab === 'div' && (
                <TabPanel tabKey="div">
                  <div className="flex items-center justify-between px-5 py-3 border-b border-gray-100 dark:border-gray-800">
                    <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                      Divergências detectadas após excluir baixas de duplicatas, agrupamentos e cancelamentos do mesmo dia
                    </span>
                    {result.divergencias.length > 0 && (
                      <Button variant="secondary" onClick={() => exportDivergenciasCSV(result.divergencias)}>
                        Exportar CSV
                      </Button>
                    )}
                  </div>
                  {result.divergencias.length === 0 ? (
                    <div className="p-8 text-center text-sm text-green-600 dark:text-green-400">
                      Nenhuma divergência encontrada! Todos os lançamentos bateram no centavo.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr>
                            <th className={thClass}>Categoria</th>
                            <th className={thClass}>Tipo</th>
                            <th className={thClass}>Operação MP</th>
                            <th className={thClass}>Lanç. TXT</th>
                            <th className={thClass}>Descrição</th>
                            <th className={thRight}>XLSX</th>
                            <th className={thRight}>TXT</th>
                            <th className={thRight}>Diferença</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                          {result.divergencias.map(d => (
                            <tr key={d.id} className="hover:bg-gray-50/70 dark:hover:bg-gray-800/40">
                              <td className={tdClass}>
                                <Badge tone="gray">{d.categoria}</Badge>
                              </td>
                              <td className={tdClass}>
                                <Badge tone={d.tipo === 'Valor divergente' ? 'amber' : 'red'}>
                                  {d.tipo}
                                </Badge>
                              </td>
                              <td className={`${tdClass} font-mono text-xs`}>{d.operacaoMp}</td>
                              <td className={`${tdClass} font-mono text-xs`}>{d.lancamentoTxt ?? '-'}</td>
                              <td className={tdClass}>{d.descricao}</td>
                              <td className={tdRight}>{fmtBRL(d.valorXlsx)}</td>
                              <td className={tdRight}>{fmtBRL(d.valorTxt)}</td>
                              <td className={`${tdRight} font-semibold ${d.diferenca < 0 ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>
                                {fmtBRL(d.diferenca)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </TabPanel>
              )}

              {activeTab === 'bridge' && (
                <TabPanel tabKey="bridge">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr>
                          <th className={thClass}>Categoria</th>
                          <th className={thRight}>XLSX (Mercado Pago)</th>
                          <th className={thRight}>TXT (ERP)</th>
                          <th className={thRight}>Diferença (TXT − XLSX)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                        {result.bridge.map(row => (
                          <tr key={row.categoria} className="hover:bg-gray-50/70 dark:hover:bg-gray-800/40">
                            <td className={`${tdClass} font-medium`}>{row.categoria}</td>
                            <td className={tdRight}>{fmtBRL(row.xlsx)}</td>
                            <td className={tdRight}>{fmtBRL(row.txt)}</td>
                            <td className={`${tdRight} font-semibold ${Math.abs(row.diferenca) < 0.01 ? 'text-green-600 dark:text-green-400' : 'text-amber-600 dark:text-amber-400'}`}>
                              {fmtBRL(row.diferenca)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </TabPanel>
              )}

              {activeTab === 'agr' && (
                <TabPanel tabKey="agr">
                  {result.agrupamentos.length === 0 ? (
                    <div className="p-8 text-center text-sm text-gray-500">Nenhum agrupamento detectado neste dia.</div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr>
                            <th className={thClass}>Op. Principal</th>
                            <th className={thClass}>Ops. Agrupadas</th>
                            <th className={thClass}>Lançamentos TXT</th>
                            <th className={thRight}>Tarifa XLSX</th>
                            <th className={thRight}>Tarifa TXT</th>
                            <th className={thRight}>Frete XLSX</th>
                            <th className={thRight}>Frete TXT</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                          {result.agrupamentos.map(a => (
                            <tr key={a.opPrincipal} className="hover:bg-gray-50/70 dark:hover:bg-gray-800/40">
                              <td className={`${tdClass} font-mono text-xs`}>{a.opPrincipal}</td>
                              <td className={`${tdClass} font-mono text-xs`}>{a.opsAgrupadas.join(', ')}</td>
                              <td className={`${tdClass} font-mono text-xs`}>{a.lancamentosTxt}</td>
                              <td className={tdRight}>{fmtBRL(a.tarifaXlsxTotal)}</td>
                              <td className={tdRight}>{fmtBRL(a.tarifaTxt)}</td>
                              <td className={tdRight}>{fmtBRL(a.freteXlsxTotal)}</td>
                              <td className={tdRight}>{fmtBRL(a.freteTxt)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </TabPanel>
              )}

              {activeTab === 'canc' && (
                <TabPanel tabKey="canc">
                  {result.cancelamentosMesmoDia.length === 0 ? (
                    <div className="p-8 text-center text-sm text-gray-500">Nenhum cancelamento integral no mesmo dia.</div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr>
                            <th className={thClass}>Operação MP</th>
                            <th className={thClass}>Data</th>
                            <th className={thRight}>Recebimento</th>
                            <th className={thRight}>Tarifas</th>
                            <th className={thRight}>Frete</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                          {result.cancelamentosMesmoDia.map(c => (
                            <tr key={c.op} className="hover:bg-gray-50/70 dark:hover:bg-gray-800/40">
                              <td className={`${tdClass} font-mono text-xs`}>{c.op}</td>
                              <td className={tdClass}>{c.data}</td>
                              <td className={tdRight}>{fmtBRL(c.recebimento)}</td>
                              <td className={tdRight}>{fmtBRL(c.tarifas)}</td>
                              <td className={tdRight}>{fmtBRL(c.frete)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </TabPanel>
              )}

              {activeTab === 'texto' && (
                <TabPanel tabKey="texto">
                  <div className="flex items-center justify-between px-5 py-3 border-b border-gray-100 dark:border-gray-800">
                    <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                      Resumo em texto simples pronto para copiar e enviar por mensagem ou e-mail
                    </span>
                    <Button variant="secondary" onClick={handleCopyReport}>
                      {copied ? 'Copiado!' : 'Copiar Relatório'}
                    </Button>
                  </div>
                  <div className="p-5">
                    <pre className="whitespace-pre-wrap rounded-lg border border-gray-200 bg-gray-50 p-4 font-mono text-xs leading-relaxed text-gray-800 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200">
                      {textReport}
                    </pre>
                  </div>
                </TabPanel>
              )}
            </TableCard>
          </>
        )}
      </div>
    </div>
  )
}
