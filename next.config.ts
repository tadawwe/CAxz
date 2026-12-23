import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

export default function createNextConfig(phase: string): NextConfig {
  const isStaticExport = process.env.GITHUB_PAGES === 'true';
  const rawBasePath = process.env.NEXT_PUBLIC_BASE_PATH || '';
  const basePath =
    isStaticExport && rawBasePath && rawBasePath !== '/'
      ? rawBasePath.replace(/\/+$/, '')
      : undefined;

  return {
    distDir: phase === PHASE_DEVELOPMENT_SERVER ? '.next-dev' : '.next',
    output: isStaticExport ? 'export' : 'standalone',
    ...(isStaticExport ? { trailingSlash: true } : {}),
    ...(basePath ? { basePath, assetPrefix: basePath } : {}),
    typescript: {
      ignoreBuildErrors: true,
    },
    eslint: {
      ignoreDuringBuilds: true,
    },
    ...(!isStaticExport
      ? {
          async headers() {
            return [
              {
                source: '/',
                headers: [
                  {
                    key: 'Cache-Control',
                    value: 'no-cache, must-revalidate',
                  },
                ],
              },
            ];
          },
        }
      : {}),
    images: {
      unoptimized: isStaticExport,
      remotePatterns: [
        {
          protocol: 'https',
          hostname: 'placehold.co',
          port: '',
          pathname: '/**',
        },
        {
          protocol: 'https',
          hostname: 'images.unsplash.com',
          port: '',
          pathname: '/**',
        },
        {
          protocol: 'https',
          hostname: 'picsum.photos',
          port: '',
          pathname: '/**',
        },
      ],
    },
  };
}
