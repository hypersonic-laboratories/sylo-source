import type { LogFields } from "./log.ts";

/** Our own errors: a content-free code a caller branches on and a log may carry, with the cause kept for the stack. */
export class ApiError<C extends string = string> extends Error {
  readonly code: C;
  constructor(code: C, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
    this.name = new.target.name;
  }
}

const SQL_STATE = /^[0-9A-Z]{5}$/;
// Node's own codes, such as EADDRINUSE or ERR_INVALID_URL: fixed names, never data.
const NODE_CODE = /^(?:E[A-Z]{2,20}|ERR_[A-Z0-9_]{1,60})$/;

/** An error as log fields: its class name, plus our code, the SQLSTATE or Node's code. Never the message: pg puts row values in it. */
export function errFields(error: unknown): LogFields {
  if (!(error instanceof Error)) {
    return { err_name: "NonError" };
  }
  if (error instanceof ApiError) {
    return { err_name: error.name, err_code: error.code };
  }
  const code: unknown = Reflect.get(error, "code");
  return typeof code === "string" && (SQL_STATE.test(code) || NODE_CODE.test(code)) ? { err_name: error.name, err_code: code } : { err_name: error.name };
}
