import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Moment',
  description: 'A one-of-a-kind visual and sound moment, generated from where you are and what is happening around you.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
