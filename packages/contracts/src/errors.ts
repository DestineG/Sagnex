import { z } from 'zod';
export const apiErrorCodeSchema = z.enum(['UNAUTHORIZED', 'FORBIDDEN', 'READ_ONLY_TOKEN', 'DESTRUCTIVE_BLOCKED', 'NOT_FOUND', 'VALIDATION_ERROR', 'SOFT_DEPENDENCY_CONFIRMATION', 'HEAD_STATUS_DERIVED', 'PRECONDITION_REQUIRED', 'REVISION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'BOUNDARY_DEPENDENCIES_REQUIRE_CONFIRMATION', 'CYCLE_DETECTED', 'ARCHIVED_ENTITY', 'INVALID_TRANSITION', 'INTERNAL_ERROR', 'CONFLICT', 'PLAN_HASH_MISMATCH']);
export const apiErrorSchema = z.object({ error: z.object({ code: apiErrorCodeSchema, message: z.string(), details: z.record(z.string(), z.unknown()).optional() }) });
export const mutationReceiptSchema = z.object({ id: z.string().uuid(), revision: z.number().int().positive(), operationKey: z.string().nullable() });
export const writeOptionsSchema = z.object({ idempotencyKey: z.string().min(1).max(255).optional(), expectedRevision: z.number().int().positive().optional() });
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;
export type ApiError = z.infer<typeof apiErrorSchema>;
export type MutationReceipt = z.infer<typeof mutationReceiptSchema>;
export type WriteOptions = z.infer<typeof writeOptionsSchema>;
