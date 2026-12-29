import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { CONFIG, type AppConfig } from '../config.js';

export interface AiModel { id: string; kind: 'chat' | 'embedding'; label: string; license: string; source: string; memoryGb: number; sha256: string; installed: boolean }
export interface ModelCall {
  event: 'call'; step: string; model: string; system: string; prompt: string; response: string; outcome: string;
  promptTokens: number; responseTokens: number; durationMs: number; promptSha256: string;
}
export type EngineEvent =
  | { event: 'step'; step: string } | { event: 'tokens'; count: number } | ModelCall
  | { event: 'result'; output: Record<string, unknown>; promptVersion: string } | { event: 'error'; message: string };

/** The AI engine container. It is the only place project text goes, and it has no route to the internet. */
@Injectable()
export class AiEngine {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  get enabled(): boolean { return !!this.config.ai; }

  async models(): Promise<AiModel[]> {
    return ((await (await this.call('GET', '/models', undefined, AbortSignal.timeout(8000))).json()) as { models: AiModel[] }).models;
  }

  async embed(texts: string[], query = false): Promise<{ model: string; vectors: number[][] }> {
    return (await (await this.call('POST', '/embed', { texts: texts.map((t) => t.slice(0, 8000)), query }, AbortSignal.timeout(120_000))).json()) as { model: string; vectors: number[][] };
  }

  /** Yields progress and ends with a result or an error. Aborting stops the model. */
  async *run(task: string, model: string, input: object, signal: AbortSignal): AsyncGenerator<EngineEvent> {
    const answer = await this.call('POST', '/run', { task, model, input }, signal);
    let rest = '';
    for await (const chunk of answer.body!.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop()!;
      for (const line of lines) yield JSON.parse(line) as EngineEvent;
    }
  }

  private async call(method: string, path: string, body: object | undefined, signal: AbortSignal): Promise<Response> {
    const ai = this.config.ai;
    if (!ai) throw new ServiceUnavailableException('The local AI is not part of this installation. See the installation guide.');
    let answer: Response;
    try {
      answer = await fetch(ai.url + path, { method, signal, headers: { 'x-engine-token': ai.token, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    } catch (e) {
      if (signal.aborted) throw signal.reason;
      throw new ServiceUnavailableException('The AI engine does not answer. It may still be starting.', { cause: e });
    }
    if (!answer.ok) {
      const { detail } = await answer.json().catch(() => ({})) as { detail?: unknown };
      throw new ServiceUnavailableException(typeof detail === 'string' ? detail : `The AI engine refused the request (${answer.status}).`);
    }
    return answer;
  }
}
