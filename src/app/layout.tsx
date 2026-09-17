import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'ARES · Autonomous Rugged Edge Sentinel',
  description: 'Policy-gated, digital-twin-validated, auditable edge decisions for industrial assets.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
