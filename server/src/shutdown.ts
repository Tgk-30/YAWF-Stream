import type { FastifyInstance } from "fastify";

type ShutdownSignal = "SIGINT" | "SIGTERM";
type ShutdownReason = ShutdownSignal | "parent exited";

/** The pipe from a program that runs this server as its helper. */
interface ParentPipe {
  once(event: "end" | "close" | "error", listener: () => void): unknown;
  removeListener(event: "end" | "close" | "error", listener: () => void): unknown;
  resume(): unknown;
  unref?(): unknown;
}

/** Closing can stall on work that will not finish. Nobody is left to notice. */
const PARENT_EXIT_LIMIT_MS = 10_000;

interface SignalRuntime {
  exitCode?: string | number | null;
  once(signal: ShutdownSignal, listener: () => void): unknown;
  removeListener(signal: ShutdownSignal, listener: () => void): unknown;
}

/** Close Fastify on container and terminal shutdown so every onClose hook runs,
 * including the database lock cleanup and active transcode termination.
 *
 * The desktop app passes its end of a pipe as `parent`. However that app ends
 * (quit, crash or update), the pipe closes and the server follows, instead of
 * running on with nothing left that can stop it. */
export function installGracefulShutdown(
  app: Pick<FastifyInstance, "close" | "log">,
  runtime: SignalRuntime = process,
  parent: ParentPipe | null = null,
  forceExit: () => void = () => process.exit(),
): () => void {
  let shutdownStarted = false;
  const requestShutdown = (signal: ShutdownReason) => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    app.log.info({ signal }, "Graceful server shutdown started.");
    void Promise.resolve()
      .then(() => app.close())
      .catch((error: unknown) => {
        runtime.exitCode = 1;
        app.log.error({ err: error, signal }, "Graceful server shutdown failed.");
      });
  };
  const onSigint = () => requestShutdown("SIGINT");
  const onSigterm = () => requestShutdown("SIGTERM");
  const onParentGone = () => {
    requestShutdown("parent exited");
    setTimeout(forceExit, PARENT_EXIT_LIMIT_MS).unref();
  };
  const ends = ["end", "close", "error"] as const;
  runtime.once("SIGINT", onSigint);
  runtime.once("SIGTERM", onSigterm);
  if (parent != null) {
    for (const event of ends) parent.once(event, onParentGone);
    parent.resume();
    // Listening keeps the server up. The pipe alone should not.
    parent.unref?.();
  }
  return () => {
    runtime.removeListener("SIGINT", onSigint);
    runtime.removeListener("SIGTERM", onSigterm);
    for (const event of ends) parent?.removeListener(event, onParentGone);
  };
}
