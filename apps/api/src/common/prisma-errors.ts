import { Prisma } from '../generated/prisma/client.js';

/** Violação de índice único (P2002): duas requisições simultâneas passaram pela conferência prévia. */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
