import type { NextConfig } from "next";

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=()',
  },
]

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || '.next',
  allowedDevOrigins: ['127.0.0.1'],
  compress: false,
  poweredByHeader: false,
  experimental: {
    cpus: Math.max(1, Number(process.env.STOCKBOARD_BUILD_CPUS ?? 2)),
  },
  turbopack: {
    root: process.cwd(),
  },
  // 「銘柄探索」(/explore) に移した画面の古い URL。初めは一時的な飛ばし（307）、落ち着いてから恒久（308）にする。
  // 問い合わせ（日付・絞り込みの market など）はそのまま付いて行く
  async redirects() {
    return [
      { source: '/period-explorer', destination: '/explore/ranking', permanent: false },
      { source: '/us/period-explorer', destination: '/explore/ranking?area=us', permanent: false },
      { source: '/us/screener', destination: '/explore?area=us', permanent: false },
      { source: '/commodities/screener', destination: '/explore?area=commodity', permanent: false },
      { source: '/stage-screener', destination: '/explore?view=matrix', permanent: false },
      { source: '/us/stage-screener', destination: '/explore?area=us&view=matrix', permanent: false },
      { source: '/screener', destination: '/explore', permanent: false },
      { source: '/ma25m-monitor', destination: '/explore/ma', permanent: false },
      { source: '/us/ma25m-monitor', destination: '/explore/ma?area=us', permanent: false },
      { source: '/trigger-discovery', destination: '/explore/ma?view=trigger', permanent: false },
      { source: '/us/trigger-discovery', destination: '/explore/ma?area=us&view=trigger', permanent: false },
      // AI 銘柄リサーチは消した（12/20）。自然文で探すのは「条件で絞る」（日本は統合スクリーナーの自然文）へ
      { source: '/ai/research', has: [{ type: 'query', key: 'market', value: 'US' }], destination: '/explore?area=us', permanent: false },
      { source: '/ai/research', destination: '/explore', permanent: false },
    ]
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
      {
        source: '/((?!_next/static|_next/image|favicon.ico|.*\\..*).*)',
        headers: [
          {
            key: 'Cache-Control',
            value: 'no-store, no-cache, must-revalidate, max-age=0',
          },
          { key: 'Pragma', value: 'no-cache' },
          { key: 'Expires', value: '0' },
        ],
      },
    ]
  },
};

export default nextConfig;
