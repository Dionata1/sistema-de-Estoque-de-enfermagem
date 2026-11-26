import readline from "node:readline";

type InputStream = NodeJS.ReadableStream;
type OutputStream = NodeJS.WritableStream;

/**
 * Leitura oculta de senha baseada no readline do Node.
 *
 * Diferente da implementação antiga (raw mode + filtro de bytes), o readline
 * preserva caracteres Unicode, símbolos de teclados ABNT2 (AltGr) e o texto
 * colado com Ctrl+V. A máscara é aplicada apenas no texto que o readline
 * escreve na linha; as sequências de controle do terminal não são alteradas.
 */
export async function readHiddenWithStreams(
  input: InputStream,
  output: OutputStream,
  prompt: string,
): Promise<string> {
  const rl = readline.createInterface({ input, output, terminal: true });
  const writeToOutput = (rl as unknown as Record<string, unknown>)
    ._writeToOutput;
  if (typeof writeToOutput !== "function") {
    rl.close();
    throw new Error("Ambiente sem suporte à leitura oculta de senha.");
  }

  const original = (writeToOutput as (text: string) => void).bind(rl);
  (rl as unknown as Record<string, unknown>)._writeToOutput = (
    text: string,
  ) => {
    if (text.startsWith(prompt)) {
      original(
        prompt + "*".repeat(Array.from(text.slice(prompt.length)).length),
      );
      return;
    }
    original("*".repeat(Array.from(text).length));
  };

  try {
    return await new Promise<string>((resolve, reject) => {
      rl.on("SIGINT", () =>
        reject(new Error("Operação cancelada pelo usuário.")),
      );
      rl.question(prompt, resolve);
    });
  } finally {
    rl.close();
    output.write("\n");
  }
}

export async function readHidden(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error(
      "A senha precisa ser digitada em um terminal interativo. Execute o comando diretamente no PowerShell/cmd, sem pipe ou redirecionamento.",
    );
  }
  return readHiddenWithStreams(process.stdin, process.stdout, prompt);
}

export async function readSecretTwiceWithStreams(
  input: InputStream,
  output: OutputStream,
  firstPrompt = "Senha: ",
  confirmPrompt = "Confirme a senha: ",
): Promise<string> {
  const first = await readHiddenWithStreams(input, output, firstPrompt);
  if (first.length === 0) {
    throw new Error("A senha não pode ficar vazia.");
  }
  const second = await readHiddenWithStreams(input, output, confirmPrompt);
  if (first !== second) {
    throw new Error(
      "As senhas informadas não coincidem. Nenhuma alteração foi feita.",
    );
  }
  return first;
}

export async function readSecretTwice(
  firstPrompt = "Senha: ",
  confirmPrompt = "Confirme a senha: ",
): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error(
      "A senha precisa ser digitada em um terminal interativo. Execute o comando diretamente no PowerShell/cmd, sem pipe ou redirecionamento.",
    );
  }
  return readSecretTwiceWithStreams(
    process.stdin,
    process.stdout,
    firstPrompt,
    confirmPrompt,
  );
}
