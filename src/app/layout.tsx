import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Strategist AI Dashboard · Account 5857187',
  description: 'Moomoo x Qoder AI Paper Trading Agent Challenge — manual-execution trading dashboard with a multi-agent strategist',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}