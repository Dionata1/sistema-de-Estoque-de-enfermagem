import type { Server } from "node:http";

/** Valida o login pela mesma rota HTTP usada pela interface web. */
export async function verifyAdminLogin(
  email: string,
  password: string,
): Promise<void> {
  const previousVercel = process.env.VERCEL;
  process.env.VERCEL = "1";
  let server: Server | undefined;

  try {
    const { app, initializeServer } = await import("../server");
    await initializeServer();

    server = await new Promise((resolve) => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });

    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Não foi possível abrir a porta de verificação.");
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const loginResponse = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const loginBody = (await loginResponse.json()) as {
      success?: boolean;
      data?: { accessToken?: string; user?: { role?: string } };
    };
    const token = loginBody.data?.accessToken;
    if (
      loginResponse.status !== 200 ||
      !loginBody.success ||
      !token ||
      loginBody.data?.user?.role !== "ADMIN"
    ) {
      throw new Error("O login com a senha cadastrada não foi confirmado.");
    }

    const adminResponse = await fetch(`${baseUrl}/api/v1/users`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const adminBody = (await adminResponse.json()) as {
      success?: boolean;
      data?: unknown;
    };
    if (
      adminResponse.status !== 200 ||
      !adminBody.success ||
      !Array.isArray(adminBody.data)
    ) {
      throw new Error("As permissões administrativas não foram confirmadas.");
    }

    console.log(
      "[CEET] Verificação OK: login autenticado e rota exclusiva de ADMIN (GET /api/v1/users) respondeu 200.",
    );
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
  }
}
