import type { VercelRequest, VercelResponse } from "@vercel/node";
import serverModule from "../dist/server.cjs";

const { app, initializeServer } = serverModule as {
  app: (req: VercelRequest, res: VercelResponse) => unknown;
  initializeServer: () => Promise<void>;
};

let ready: Promise<void> | null = null;

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!ready) {
    ready = initializeServer().catch((error) => {
      ready = null;
      throw error;
    });
  }
  try {
    await ready;
  } catch (error) {
    console.error("[CEET-SERVER] Falha ao inicializar no Vercel:", error);
    return res.status(503).json({
      success: false,
      message: "Serviço temporariamente indisponível.",
      code: "INIT_FAILED",
    });
  }
  return app(req, res);
}
