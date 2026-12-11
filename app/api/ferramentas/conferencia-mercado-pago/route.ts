export const runtime = 'nodejs'

import { NextRequest, NextResponse } from 'next/server'
import * as XLSX from 'xlsx'
import { createClient } from '@/lib/supabase/server'
import { logToolUsage } from '@/lib/supabase/tool-usage'
import { logActivity } from '@/lib/supabase/activity-log'
import { parseMpRowsFromSheet, reconcileMercadoPago } from '@/lib/mercado-pago/reconcile'

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })

  try {
    const formData = await request.formData()
    const mpFile = formData.get('mpFile') as File | null
    const txtFile = formData.get('txtFile') as File | null

    if (!mpFile || !txtFile) {
      return NextResponse.json(
        { error: 'Envie o extrato do Mercado Pago (.xlsx/.csv) e o relatório do ERP (.txt).' },
        { status: 400 }
      )
    }

    const mpBuffer = Buffer.from(await mpFile.arrayBuffer())
    const workbook = XLSX.read(mpBuffer, { type: 'buffer' })
    const sheetName = workbook.SheetNames[0]
    if (!sheetName) {
      return NextResponse.json({ error: 'Planilha do Mercado Pago está vazia.' }, { status: 400 })
    }
    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], { header: 1 })
    const mpRows = parseMpRowsFromSheet(rawRows)

    const txtBuffer = Buffer.from(await txtFile.arrayBuffer())
    const txtContent = txtBuffer.toString('latin1')

    const result = reconcileMercadoPago(mpRows, txtContent)

    await logToolUsage(supabase, user.id, 'conferencia-mercado-pago', 2)
    await logActivity(user.id, 'tool_run', 'Processou a Conferência Mercado Pago')

    return NextResponse.json(result)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erro ao processar os arquivos.'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
