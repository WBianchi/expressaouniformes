import type { NextConfig } from 'next';
const nextConfig:NextConfig={
  // Use the in-process compiler API; the local runtime does not relay child CLI stdout.
  experimental:{useTypeScriptCli:false},
  async redirects() {
    // "sob medida" virou "Monte seu pedido" (orçamento para empresas)
    return [
      { source: "/sob-medida", destination: "/orcamento", permanent: true },
      // endereço antigo da Vercel → domínio da loja (só o de produção; previews continuam abrindo)
      {
        source: "/:path*",
        has: [{ type: "host", value: "expressaouniformes.vercel.app" }],
        destination: "https://loja.expressaouniformes.com.br/:path*",
        permanent: true,
      },
    ];
  },
};
export default nextConfig;
