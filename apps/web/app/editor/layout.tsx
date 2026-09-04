'use client'
import Box from '@mui/material/Box'
import Drawer from '@mui/material/Drawer'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import ListItemIcon from '@mui/material/ListItemIcon'
import ListItemText from '@mui/material/ListItemText'
import Divider from '@mui/material/Divider'
import Typography from '@mui/material/Typography'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import RouteIcon from '@mui/icons-material/Route'
import PolylineIcon from '@mui/icons-material/Polyline'
import HomeIcon from '@mui/icons-material/Home'

const DRAWER_WIDTH = 200

const navItems = [
  { href: '/editor/lines',     icon: <RouteIcon fontSize="small" />,      label: '路線・停留所' },
  { href: '/editor/geometry',  icon: <PolylineIcon fontSize="small" />,   label: '線形編集' },
]

export default function EditorLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()

  return (
    <Box sx={{ display: 'flex', height: '100%', overflow: 'hidden' }}>
      <Drawer
        variant="permanent"
        sx={{
          width: DRAWER_WIDTH,
          flexShrink: 0,
          '& .MuiDrawer-paper': { width: DRAWER_WIDTH, position: 'relative', height: '100%' },
        }}
      >
        <Box sx={{ p: 1.5, borderBottom: '1px solid', borderColor: 'divider' }}>
          <Typography variant="caption" color="text.secondary" fontWeight={600} letterSpacing={1}>
            EDITOR
          </Typography>
        </Box>
        <List dense>
          <ListItemButton component={Link} href="/">
            <ListItemIcon sx={{ minWidth: 32 }}><HomeIcon fontSize="small" /></ListItemIcon>
            <ListItemText primary="地図に戻る" primaryTypographyProps={{ fontSize: 13 }} />
          </ListItemButton>
          <Divider sx={{ my: 0.5 }} />
          {navItems.map(({ href, icon, label }) => (
            <ListItemButton
              key={href}
              component={Link}
              href={href}
              selected={pathname.startsWith(href)}
            >
              <ListItemIcon sx={{ minWidth: 32 }}>{icon}</ListItemIcon>
              <ListItemText primary={label} primaryTypographyProps={{ fontSize: 13 }} />
            </ListItemButton>
          ))}
        </List>
      </Drawer>

      <Box component="main" sx={{ flex: 1, overflow: 'auto', p: 3 }}>
        {children}
      </Box>
    </Box>
  )
}
