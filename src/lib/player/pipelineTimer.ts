// Pipeline timing utility for StoryPlayer LLM pipelines.
// Extracted from StoryPlayer.svelte (SPLIT-P1); logging payload and call sites
// are unchanged — the transparency pane sees identical entries.

import { addLogEntry } from "$lib/stores/transparencyStore";

export interface TimingStep {
  name: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  meta?: Record<string, unknown>;
}

/**
 * Lightweight pipeline timing utility.
 * Usage: const timer = createPipelineTimer('generateDialogue');
 *        timer.startStep('llmCall'); ... timer.endStep({ tokens: 42 });
 *        const result = timer.finish(); // logs to console + transparency pane
 *
 * `now` is injectable for tests; defaults to performance.now.
 */
export function createPipelineTimer(
  pipelineName: string,
  now: () => number = () => performance.now()
) {
  const pipelineStart = now();
  const steps: TimingStep[] = [];
  let currentStep: { name: string; startMs: number } | null = null;

  return {
    startStep(name: string) {
      // Auto-close previous step if still open
      if (currentStep) {
        const endMs = now() - pipelineStart;
        steps.push({
          name: currentStep.name,
          startMs: currentStep.startMs,
          endMs,
          durationMs: endMs - currentStep.startMs,
        });
      }
      currentStep = { name, startMs: now() - pipelineStart };
    },

    endStep(meta?: Record<string, unknown>) {
      if (!currentStep) return;
      const endMs = now() - pipelineStart;
      steps.push({
        name: currentStep.name,
        startMs: currentStep.startMs,
        endMs,
        durationMs: endMs - currentStep.startMs,
        meta,
      });
      currentStep = null;
    },

    /**
     * Time one CONCURRENT operation (e.g. a Promise.all member) as its own
     * step without touching the sequential startStep/endStep cursor — spans
     * may overlap each other and any open step. The step is recorded when the
     * promise settles (also on rejection, so a failure still shows where the
     * time went).
     */
    async timeAsync<T>(name: string, work: Promise<T>): Promise<T> {
      const startMs = now() - pipelineStart;
      try {
        return await work;
      } finally {
        const endMs = now() - pipelineStart;
        steps.push({ name, startMs, endMs, durationMs: endMs - startMs });
      }
    },

    finish() {
      // Close any open step
      if (currentStep) {
        const endMs = now() - pipelineStart;
        steps.push({
          name: currentStep.name,
          startMs: currentStep.startMs,
          endMs,
          durationMs: endMs - currentStep.startMs,
        });
        currentStep = null;
      }

      const totalMs = now() - pipelineStart;
      const stepSummary = steps.map(s => `${s.name}: ${Math.round(s.durationMs)}ms`).join(', ');

      console.log(`[Timing] ${pipelineName} total: ${Math.round(totalMs)}ms | ${stepSummary}`);

      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'safe',
        source: 'timing',
        message: `${pipelineName}: ${Math.round(totalMs)}ms`,
        details: {
          totalMs: Math.round(totalMs),
          steps: Object.fromEntries(steps.map(s => [s.name, {
            durationMs: Math.round(s.durationMs),
            ...(s.meta || {}),
          }])),
        }
      });

      return { totalMs, steps };
    },
  };
}
