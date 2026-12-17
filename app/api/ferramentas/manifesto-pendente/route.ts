export const runtime = 'nodejs'

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { logToolUsage } from '@/lib/supabase/tool-usage'
import { logActivity } from '@/lib/supabase/activity-log'
import type { ManifestoPayload } from '@/lib/manifesto-pendente/format'

interface BotApiConfig {
  url: string
  apiKey?: string
  headerName?: string
}

function parseApiConfig(raw: string | undefined): BotApiConfig | null {
  if (!raw || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw) as Partial<BotApiConfig>
    if (parsed.url && typeof parsed.url === 'string') {
      return {
        url: parsed.url.trim(),
        apiKey: parsed.apiKey?.trim(),
        headerName: parsed.headerName?.trim() || 'x-api-key',
      }
    }
    return null
  } catch {
    if (raw.trim().startsWith('http')) {
      return { url: raw.trim(), headerName: 'x-api-key' }
    }
    return null
  }
}

export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })

  try {
    const adminClient = createAdminClient()
    const { data: integration } = await adminClient
      .from('integrations')
      .select('value')
      .eq('slug', 'manifesto-pendente-api')
      .maybeSingle()

    const config = parseApiConfig(integration?.value)
    if (!config) {
      return NextResponse.json(
        {
          error:
            'API do robô não configurada. Cadastre {"url":"https://...","apiKey":"...","headerName":"x-api-key"} em Administração → Conexões (manifesto-pendente-api).',
        },
        { status: 400 }
      )
    }

    const headers: Record<string, string> = { Accept: 'application/json' }
    if (config.apiKey) {
      const headerName = config.headerName || 'x-api-key'
      if (headerName.toLowerCase() === 'authorization' && !config.apiKey.toLowerCase().startsWith('bearer ')) {
        headers[headerName] = `Bearer ${config.apiKey}`
      } else {
        headers[headerName] = config.apiKey
      }
    }

    const res = await fetch(config.url, { headers, cache: 'no-store' })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      return NextResponse.json(
        { error: `Erro ao consultar API do robô (HTTP ${res.status}): ${text.slice(0, 200)}` },
        { status: 502 }
      )
    }

    const data = (await res.json()) as ManifestoPayload
    if (!data || !Array.isArray(data.rows)) {
      return NextResponse.json(
        { error: 'Resposta da API do robô não contém a lista "rows" esperada.' },
        { status: 502 }
      )
    }

    await logToolUsage(supabase, user.id, 'manifesto-pendente', 1)
    return NextResponse.json(data)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erro ao consultar API do robô.'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })

  try {
    const body = (await request.json()) as { messages?: string[] }
    const messages = (body.messages ?? []).map(m => m.trim()).filter(Boolean)

    if (messages.length === 0) {
      return NextResponse.json({ error: 'Nenhuma mensagem para enviar.' }, { status: 400 })
    }

    const adminClient = createAdminClient()
    const { data: integration } = await adminClient
      .from('integrations')
      .select('value')
      .eq('slug', 'discord-manifesto-pendente')
      .maybeSingle()

    const webhook = integration?.value?.trim()
    if (!webhook || !webhook.startsWith('https://discord.com/api/webhooks/')) {
      return NextResponse.json(
        { error: 'Webhook do Discord não configurado. Configure em Administração → Conexões (discord-manifesto-pendente).' },
        { status: 400 }
      )
    }

    let sentCount = 0
    for (const content of messages) {
      const res = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: content.slice(0, 2000) }),
      })
      if (!res.ok) {
        const errText = await res.text().catch(() => '')
        return NextResponse.json(
          { error: `Erro ao enviar para o Discord (HTTP ${res.status}): ${errText.slice(0, 200)}` },
          { status: 500 }
        )
      }
      sentCount++
    }

    await logToolUsage(supabase, user.id, 'manifesto-pendente', 1)
    await logActivity(user.id, 'tool_run', `Enviou ${sentCount} mensagem(ns) de Manifesto Pendente para o Discord`)

    return NextResponse.json({ ok: true, sentCount })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erro ao enviar para o Discord.'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
