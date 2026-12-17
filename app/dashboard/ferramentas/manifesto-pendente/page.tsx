'use client'

import { useEffect, useMemo, useState } from 'react'
import { PageHeader } from '@/components/ui/page-header'
import { Card, TableCard } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { KpiCard } from '@/components/ui/kpi-card'
import { Tabs, TabPanel, type TabDef } from '@/components/ui/tabs'
import {
  TH_CLASS as thClass,
  TH_RIGHT_CLASS as thRight,
  TD_CLASS as tdClass,
  TD_RIGHT_CLASS as tdRight,
} from '@/components/ui/table'
import {
  buildDiscordMessagesByStore,
  formatBRL,
  formatExtractedAt,
  groupByEmpresa,
  parseValorBR,
  type ManifestoPayload,
} from '@/lib/manifesto-pendente/format'

type Tab = 'tudo' | 'discord'

interface EditableMessage {
  key: string
  empresa: string
  part: number
  totalParts: number
  text: string
}

export default function ManifestoPendentePage() {
  const [payload, setPayload] = useState<ManifestoPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sendSuccess, setSendSuccess] = useState<string | null>(null)

  const [activeTab, setActiveTab] = useState<Tab>('tudo')
  const [filterEmpresa, setFilterEmpresa] = useState<string>('TODAS')
  const [filterOperacao, setFilterOperacao] = useState<string>('TODAS')
  const [search, setSearch] = useState('')

  const [discordEmpresa, setDiscordEmpresa] = useState<string>('TODAS')
  const [editableMessages, setEditableMessages] = useState<EditableMessage[]>([])
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  async function fetchManifesto() {
    setLoading(true)
    setError(null)
    setSendSuccess(null)
    try {
      const res = await fetch('/api/ferramentas/manifesto-pendente', { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? 'Erro ao buscar dados da API.')
      } else {
        setPayload(data as ManifestoPayload)
      }
    } catch {
      setError('Falha de comunicação com o servidor.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchManifesto()
  }, [])

  const groups = useMemo(() => (payload ? groupByEmpresa(payload.rows) : []), [payload])

  const totalValor = useMemo(
    () => groups.reduce((acc, g) => acc + g.totalValor, 0),
    [groups]
  )

  const filteredRows = useMemo(() => {
    if (!payload) return []
    const q = search.trim().toLowerCase()
    return payload.rows.filter(r => {
      if (filterEmpresa !== 'TODAS' && String(r.EMPRESA).trim() !== filterEmpresa) return false
      if (filterOperacao !== 'TODAS' && r.OPERACAO !== filterOperacao) return false
      if (q) {
        const hay = `${r.NUMERO_NF} ${r.PESSOA} ${r.CNPJ_CPF} ${r.CHAVE_ACESSO}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [payload, filterEmpresa, filterOperacao, search])

  useEffect(() => {
    if (!payload) {
      setEditableMessages([])
      return
    }
    const grouped = buildDiscordMessagesByStore(payload, discordEmpresa)
    const flat: EditableMessage[] = []
    for (const g of grouped) {
      g.chunks.forEach((text, idx) => {
        flat.push({
          key: `${g.empresa}-${idx}`,
          empresa: g.empresa,
          part: idx + 1,
          totalParts: g.chunks.length,
          text,
        })
      })
    }
    setEditableMessages(flat)
  }, [payload, discordEmpresa])

  function handleEditMessage(key: string, value: string) {
    setEditableMessages(prev => prev.map(m => (m.key === key ? { ...m, text: value } : m)))
  }

  async function handleCopy(key: string, text: string) {
    await navigator.clipboard.writeText(text)
    setCopiedKey(key)
    setTimeout(() => setCopiedKey(null), 2000)
  }

  async function handleSendDiscord() {
    if (editableMessages.length === 0) return
    setSending(true)
    setError(null)
    setSendSuccess(null)
    try {
      const res = await fetch('/api/ferramentas/manifesto-pendente', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: editableMessages.map(m => m.text) }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? 'Erro ao enviar para o Discord.')
      } else {
        setSendSuccess(`${data.sentCount} mensagem(ns) enviada(s) para o Discord com sucesso!`)
      }
    } catch {
      setError('Falha de comunicação ao enviar para o Discord.')
    } finally {
      setSending(false)
    }
  }

  const tabs: TabDef<Tab>[] = payload
    ? [
        {
          key: 'tudo',
          label: 'Todas as Notas',
          count: payload.rows.length,
          border: 'border-sky-600',
          text: 'text-sky-600 dark:text-sky-400',
        },
        {
          key: 'discord',
          label: 'Enviar para Discord (Webhook)',
          count: editableMessages.length,
          border: 'border-indigo-600',
          text: 'text-indigo-600 dark:text-indigo-400',
        },
      ]
    : []

  return (
    <div className="min-h-screen">
      <PageHeader
        title="Manifesto Pendente"
        subtitle="Consulta notas pendentes de importação na API do robô e envia resumo por loja para o Discord via webhook"
      />

      <div className="p-8 max-w-7xl mx-auto space-y-6">
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                Conexão com a API do Robô
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {payload
                  ? `${payload.route ?? 'Fluxo Fiscal'} · ${payload.filename ?? 'manifesto_pendente_importacao.csv'} · Extraído em ${formatExtractedAt(payload.extracted_at)}`
                  : 'Clique em "Atualizar da API" para buscar as notas pendentes.'}
              </p>
            </div>
            <Button onClick={fetchManifesto} loading={loading}>
              {loading ? 'Consultando API...' : 'Atualizar da API'}
            </Button>
          </div>

          {error && (
            <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
              {error}
            </div>
          )}

          {sendSuccess && (
            <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
              {sendSuccess}
            </div>
          )}
        </Card>

        {payload && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <KpiCard
                label="Notas Pendentes"
                value={payload.rows.length}
                accent="#0284c7"
                sub={payload.route ?? 'Fluxo Fiscal'}
              />
              <KpiCard
                label="Valor Total Pendente"
                value={totalValor}
                format={formatBRL}
                accent="#d97706"
                sub={`${groups.length} ${groups.length === 1 ? 'loja' : 'lojas'}`}
              />
              <KpiCard
                label="Lojas com Pendência"
                value={groups.length}
                accent="#4f46e5"
                sub={groups.map(g => `Loja ${g.empresa}`).join(', ')}
              />
              <KpiCard
                label="Mensagens Discord"
                value={editableMessages.length}
                accent="#059669"
                sub="Separadas por loja"
              />
            </div>

            <TableCard>
              <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />

              {activeTab === 'tudo' && (
                <TabPanel tabKey="tudo">
                  <div className="p-4 border-b border-gray-100 dark:border-gray-800 space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setFilterEmpresa('TODAS')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                          filterEmpresa === 'TODAS'
                            ? 'bg-sky-600 text-white border-sky-600'
                            : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800'
                        }`}
                      >
                        Todas ({payload.rows.length})
                      </button>
                      {groups.map(g => (
                        <button
                          key={g.empresa}
                          type="button"
                          onClick={() => setFilterEmpresa(g.empresa)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                            filterEmpresa === g.empresa
                              ? 'bg-sky-600 text-white border-sky-600'
                              : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800'
                          }`}
                        >
                          Loja {g.empresa} ({g.totalNotas} · {formatBRL(g.totalValor)})
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <input
                        type="text"
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        placeholder="Buscar por NF, pessoa, CNPJ ou chave..."
                        className="flex-1 min-w-[220px] rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-sky-500"
                      />
                      <select
                        value={filterOperacao}
                        onChange={e => setFilterOperacao(e.target.value)}
                        className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-800 dark:text-gray-200"
                      >
                        <option value="TODAS">Todas operações</option>
                        <option value="Saída">Saída</option>
                        <option value="Entrada">Entrada</option>
                      </select>
                    </div>
                  </div>

                  {filteredRows.length === 0 ? (
                    <div className="p-8 text-center text-sm text-gray-500">
                      Nenhuma nota encontrada com os filtros selecionados.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr>
                            <th className={thClass}>Loja</th>
                            <th className={thClass}>NF / Série</th>
                            <th className={thClass}>Operação</th>
                            <th className={thClass}>Pessoa</th>
                            <th className={thClass}>CNPJ/CPF</th>
                            <th className={thClass}>Autorização</th>
                            <th className={thRight}>Valor</th>
                            <th className={thClass}>Situação</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                          {filteredRows.map((r, idx) => (
                            <tr
                              key={`${r.CHAVE_ACESSO}-${idx}`}
                              className="hover:bg-gray-50/70 dark:hover:bg-gray-800/40"
                            >
                              <td className={tdClass}>
                                <Badge tone="blue">Loja {r.EMPRESA}</Badge>
                              </td>
                              <td className={`${tdClass} font-mono text-xs`}>
                                {r.NUMERO_NF} <span className="text-gray-400">S{r.SERIE}</span>
                              </td>
                              <td className={tdClass}>
                                <Badge tone={r.OPERACAO === 'Entrada' ? 'amber' : 'gray'}>
                                  {r.OPERACAO}
                                </Badge>
                              </td>
                              <td className={tdClass}>{r.PESSOA}</td>
                              <td className={`${tdClass} font-mono text-xs`}>{r.CNPJ_CPF}</td>
                              <td className={`${tdClass} text-xs whitespace-nowrap`}>{r.AUTORIZACAO}</td>
                              <td className={`${tdRight} font-semibold whitespace-nowrap`}>
                                {formatBRL(parseValorBR(r.VALOR))}
                              </td>
                              <td className={tdClass}>
                                <Badge tone="green">{r.SITUACAO}</Badge>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </TabPanel>
              )}

              {activeTab === 'discord' && (
                <TabPanel tabKey="discord">
                  <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                        Filtrar envio por loja:
                      </label>
                      <select
                        value={discordEmpresa}
                        onChange={e => setDiscordEmpresa(e.target.value)}
                        className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-800 dark:text-gray-200"
                      >
                        <option value="TODAS">Todas as lojas (separadas por loja)</option>
                        {groups.map(g => (
                          <option key={g.empresa} value={g.empresa}>
                            Somente Loja {g.empresa} ({g.totalNotas} notas)
                          </option>
                        ))}
                      </select>
                    </div>

                    <Button
                      onClick={handleSendDiscord}
                      loading={sending}
                      disabled={editableMessages.length === 0}
                    >
                      {sending
                        ? 'Enviando...'
                        : `Enviar ${editableMessages.length} ${editableMessages.length === 1 ? 'mensagem' : 'mensagens'} para o Discord`}
                    </Button>
                  </div>

                  <div className="p-5 space-y-4">
                    {editableMessages.length === 0 ? (
                      <div className="p-6 text-center text-sm text-gray-500">
                        Nenhuma mensagem para formatar.
                      </div>
                    ) : (
                      editableMessages.map(msg => (
                        <div
                          key={msg.key}
                          className="rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/60 dark:bg-gray-900/50 p-4 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Badge tone="blue">Loja {msg.empresa}</Badge>
                              {msg.totalParts > 1 && (
                                <span className="text-xs text-gray-500">
                                  Parte {msg.part} de {msg.totalParts}
                                </span>
                              )}
                              <span
                                className={`text-xs ${
                                  msg.text.length > 2000 ? 'text-red-600 font-semibold' : 'text-gray-400'
                                }`}
                              >
                                {msg.text.length} / 2000 caracteres
                              </span>
                            </div>
                            <Button variant="secondary" onClick={() => handleCopy(msg.key, msg.text)}>
                              {copiedKey === msg.key ? 'Copiado!' : 'Copiar'}
                            </Button>
                          </div>
                          <textarea
                            rows={Math.min(16, Math.max(5, msg.text.split('\n').length + 1))}
                            value={msg.text}
                            onChange={e => handleEditMessage(msg.key, e.target.value)}
                            className="w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950 p-3 font-mono text-xs leading-relaxed text-gray-800 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          />
                        </div>
                      ))
                    )}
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
