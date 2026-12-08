/**
 * A failure that a client can report to the user.
 *
 * Carries a stable `code` the panel maps to its own wording, plus optional
 * `details` such as compile diagnostics.
 */
export class DocumentError extends Error {
  /**
   * @param code - stable machine-readable code, e.g. `typst/compile-failed`.
   * @param message - human-readable explanation.
   * @param details - optional structured payload.
   */
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
  }
}
