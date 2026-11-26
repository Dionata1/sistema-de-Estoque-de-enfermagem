/**
 * CEET Estoque de Enfermagem - Validação de CNPJ (RN-010).
 *
 * Módulo compartilhado entre o servidor (`server.ts`) e a interface
 * (`src/components/*`). A validação do BACKEND é a autoridade: ela decide se o
 * cadastro entra. A checagem do frontend existe apenas para dar retorno imediato
 * ao usuário e para não exibir selos de "válido" sobre um documento inválido.
 *
 * Antes desta implementação o backend aceitava qualquer string não-vazia no
 * cadastro do fornecedor. Um CNPJ de 13 dígitos ou com dígitos verificadores
 * errados era gravado, e a interface exibia o selo "CNPJ VÁLIDO" incondicionalmente
 * — inclusive sobre o fornecedor real já gravado com 17 dígitos.
 */

/** Um CNPJ tem 14 dígitos: 8 da base (raiz/filial) + 4 de ordem + 2 verificadores. */
export const CNPJ_LENGTH = 14;

/** Pesos do 1º dígito verificador, aplicados aos 12 primeiros dígitos. */
const FIRST_CHECK_WEIGHTS = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

/** Pesos do 2º dígito verificador, aplicados aos 13 primeiros dígitos. */
const SECOND_CHECK_WEIGHTS = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

/**
 * Reduz o CNPJ aos seus dígitos.
 *
 * Aceita tanto a máscara ("12.345.678/0001-90") quanto somente números
 * ("12345678000190"): a validação é feita sempre sobre os dígitos, então as duas
 * formas descrevem o mesmo documento. Espelha `normalizeDigitsKey` do
 * `db/ceetStore.ts` e a expressão `cnpjDigits` do `db/schema.ts`, que já
 * normalizam o CNPJ nos índices UNIQUE.
 */
export function cnpjDigits(value: string | null | undefined): string {
  return String(value ?? "").replace(/[^0-9]/g, "");
}

/** Calcula um dígito verificador a partir dos pesos informados. */
function checkDigit(digits: string, weights: number[]): number {
  const sum = weights.reduce(
    (acc, weight, index) => acc + Number(digits[index]) * weight,
    0,
  );
  const rest = sum % 11;
  // Regra oficial: resto 0 ou 1 gera dígito 0; nos demais casos, 11 - resto.
  return rest < 2 ? 0 : 11 - rest;
}

/**
 * Calcula os dois dígitos verificadores de uma base de 12 dígitos e devolve o
 * CNPJ completo com 14 dígitos.
 *
 * Usado pelos testes para gerar CNPJs válidos e únicos por chamada: sem isso,
 * qualquer base de 14 dígitos aleatórios seria recusada pela validação de DV.
 */
export function cnpjWithCheckDigits(base12: string): string {
  const base = cnpjDigits(base12);
  if (base.length !== CNPJ_LENGTH - 2) {
    throw new Error(
      `A base do CNPJ deve ter ${CNPJ_LENGTH - 2} dígitos, recebeu ${base.length}.`,
    );
  }
  const first = checkDigit(base, FIRST_CHECK_WEIGHTS);
  const second = checkDigit(base + String(first), SECOND_CHECK_WEIGHTS);
  return `${base}${first}${second}`;
}

/**
 * Indica se o CNPJ tem 14 dígitos e os dois dígitos verificadores corretos.
 *
 * Sequências de dígitos repetidos ("11.111.111/1111-11") passam no cálculo, mas
 * não são CNPJs válidos na prática, então são recusadas aqui.
 */
export function isValidCnpj(value: string | null | undefined): boolean {
  const digits = cnpjDigits(value);
  if (digits.length !== CNPJ_LENGTH) return false;
  if (/^(\d)\1{13}$/.test(digits)) return false;

  const firstCheck = checkDigit(digits.slice(0, 12), FIRST_CHECK_WEIGHTS);
  if (Number(digits[12]) !== firstCheck) return false;

  const secondCheck = checkDigit(digits.slice(0, 13), SECOND_CHECK_WEIGHTS);
  return Number(digits[13]) === secondCheck;
}

/**
 * Aplica a máscara oficial sobre os dígitos já normalizados.
 * Devolve a entrada original quando ela não tem 14 dígitos, para não exibir
 * uma máscara truncada enquanto o usuário ainda está digitando.
 */
export function formatCnpj(value: string | null | undefined): string {
  const digits = cnpjDigits(value);
  if (digits.length !== CNPJ_LENGTH) return String(value ?? "");
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
}

/**
 * Mensagem de erro específica para o cadastro, ou `null` quando o CNPJ é válido.
 * O texto cita o formato esperado e o motivo da recusa, para que o usuário saiba
 * corrigir sem consultar documentação.
 */
export function cnpjValidationMessage(
  value: string | null | undefined,
): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) {
    return "Informe o CNPJ do fornecedor (RN-010).";
  }

  const digits = cnpjDigits(raw);
  if (digits.length !== CNPJ_LENGTH) {
    return `O CNPJ deve ter ${CNPJ_LENGTH} dígitos. Ex: 12.345.678/0001-90 (RN-010).`;
  }
  if (/^(\d)\1{13}$/.test(digits)) {
    return "O CNPJ informado não é válido (dígitos repetidos). Confira o número (RN-010).";
  }
  if (!isValidCnpj(digits)) {
    return "O CNPJ informado não confere: os dígitos verificadores são inválidos (RN-010).";
  }
  return null;
}
