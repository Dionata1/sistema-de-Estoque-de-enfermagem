import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import bcrypt from "bcryptjs";
import {
  readHiddenWithStreams,
  readSecretTwiceWithStreams,
} from "../scripts/hidden-input";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 25));

test("entrada oculta preserva símbolos, acentos e emoji sem alterar o valor", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let echoed = "";
  output.on("data", (chunk) => {
    echoed += chunk.toString("utf8");
  });

  const senha = "Adminceet@2026ção😀";
  const leitura = readHiddenWithStreams(input, output, "Senha: ");
  await tick();
  input.write(senha);
  input.write("\n");

  assert.equal(await leitura, senha);
  assert.ok(echoed.includes("Senha: "));
  assert.ok(!echoed.includes("Adminceet"));
  assert.ok(echoed.includes("*"));
});

test("confirmação diferente rejeita a operação", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();

  const leitura = readSecretTwiceWithStreams(
    input,
    output,
    "Senha: ",
    "Confirme: ",
  );
  await tick();
  input.write("Senha@123\n");
  await tick();
  input.write("Senha@124\n");

  await assert.rejects(leitura, /não coincidem/);
});

test("hash continua bcryptjs custo 10 e a comparação não transforma a senha", () => {
  const senha = "Senha@2026ção";
  const hash = bcrypt.hashSync(senha, 10);
  assert.match(hash, /^\$2[aby]\$10\$/);
  assert.ok(bcrypt.compareSync(senha, hash));
  assert.ok(!bcrypt.compareSync(`${senha} `, hash));
});
