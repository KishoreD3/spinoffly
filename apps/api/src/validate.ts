import type { MiddlewareHandler, ValidationTargets } from 'hono';
import { validator } from 'hono/validator';
import type { z } from 'zod';

/** Zod validation that returns a clear 400 with field-level issues. */
export function zValidator<T extends z.ZodTypeAny, Target extends keyof ValidationTargets>(target: Target, schema: T) {
  return validator(target, (value, c) => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      return c.json(
        {
          error: 'Invalid request',
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
        400,
      );
    }
    return parsed.data as z.infer<T>;
  }) as MiddlewareHandler<
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    any,
    string,
    { in: { [K in Target]: z.input<T> }; out: { [K in Target]: z.infer<T> } }
  >;
}
