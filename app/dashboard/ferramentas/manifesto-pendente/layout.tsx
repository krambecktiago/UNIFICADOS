import type { Metadata } from 'next'
import { requireToolAccess } from '@/lib/supabase/tool-access'
import { logToolVisit } from '@/lib/supabase/tool-usage'

export const metadata: Metadata = {
  title: 'Manifesto Pendente',
}

export default async function Layout({ children }: { children: React.ReactNode }) {
  await requireToolAccess('manifesto-pendente')
  await logToolVisit('manifesto-pendente')
  return <>{children}</>
}
