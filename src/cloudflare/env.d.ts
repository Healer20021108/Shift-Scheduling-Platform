/** Cloudflare Workers 執行環境提供的模組 */
declare module 'cloudflare:workers' {
  export abstract class DurableObject<Env = unknown> {
    protected ctx: import('./types').DurableObjectState;
    protected env: Env;
    constructor(ctx: import('./types').DurableObjectState, env: Env);
  }
}
