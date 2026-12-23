/** Regola unica per registrazione e reimpostazione: prima il reset accettava 6 caratteri. */
export const PASSWORD_MIN_LENGTH = 8;

export function validatePassword(pwd: string): string | null {
  if (pwd.length < PASSWORD_MIN_LENGTH) {
    return `La password deve essere di almeno ${PASSWORD_MIN_LENGTH} caratteri.`;
  }
  if (!/\d/.test(pwd)) return "La password deve contenere almeno un numero.";
  if (!/[a-zA-Z]/.test(pwd)) return "La password deve contenere almeno una lettera.";
  return null;
}
