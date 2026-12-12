import type { Metadata, Viewport } from 'next';
import { Inter, Newsreader } from 'next/font/google';
import './globals.css';
import { PrefsProvider } from '@/components/Prefs';
import { ToastProvider } from '@/components/ui';

const ui = Inter({ subsets: ['latin'], variable: '--font-ui', display: 'swap' });
const display = Newsreader({ subsets: ['latin'], variable: '--font-display', display: 'swap', style: ['normal', 'italic'], axes: ['opsz'] });

export const metadata: Metadata = { title: 'Koup Agents', description: 'Chat with the Koup agent team' };
export const viewport: Viewport = {
  width: 'device-width', initialScale: 1, viewportFit: 'cover',
  themeColor: [{ media: '(prefers-color-scheme: light)', color: '#faf9f5' }, { media: '(prefers-color-scheme: dark)', color: '#262624' }],
};

// Applies the stored theme before paint, so there is no flash.
const themeScript = `(function(){try{var t=localStorage.getItem('ka_theme')||'system';var d=t==='dark'||(t==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d);}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${ui.variable} ${display.variable}`}>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body><PrefsProvider><ToastProvider>{children}</ToastProvider></PrefsProvider></body>
    </html>
  );
}
