import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: ['@ycs/protocol', '@ycs/client'],
  poweredByHeader: false,
  devIndicators: false,
  // Keep a single authoritative agent rule file (repo-root AGENTS.md); do not generate others.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
