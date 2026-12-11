import type { Metadata } from 'next'
import { requireToolAccess } from '@/lib/supabase/tool-access'
import { logToolVisit } from '@/lib/supabase/tool-usage'

export const metadata: Metadata = {
  title: 'Conferência Mercado Pago',
}

export default async function Layout({ children }: { children: React.ReactNode }) {
  await requireToolAccess('conferencia-mercado-pago')
  await logToolVisit('conferencia-mercado-pago')
  return <>{children}</>
}
