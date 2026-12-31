import { Link } from 'react-router'
import { MessagesSquare } from 'lucide-react'
import { Card, CardBody, CardHeader } from '../../components/ui'

/** The way to the Catat chat history of all members (SPEC 7.36, owner/admin). */
export function RiwayatCatatCard() {
  return (
    <Card>
      <CardHeader title="Riwayat Catat" subtitle="Pesan di halaman Catat, semua anggota" action={<MessagesSquare className="h-5 w-5 text-slate-400" />} />
      <CardBody>
        <Link to="/pengaturan/riwayat-catat" className="text-sm font-medium text-brand-700 hover:underline">
          Buka riwayat percakapan
        </Link>
      </CardBody>
    </Card>
  )
}
