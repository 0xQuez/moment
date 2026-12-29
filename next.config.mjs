import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Pin the bundler root to this repo so a stray lockfile in a parent directory can never
// become the build root (Next warns about exactly that when a parent has a package-lock.json).
const root = dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  turbopack: { root },
};

export default nextConfig;
