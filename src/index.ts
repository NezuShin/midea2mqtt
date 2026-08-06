import { Midea2Mqtt } from './midea2mqtt';

async function main(): Promise<void> {
  const app = Midea2Mqtt.instance;

  const shutdown = async (signal: string): Promise<void> => {
    console.error(`Received ${signal}, shutting down...`);
    try {
      await app.stop();
    } catch (err) {
      console.error('Shutdown error:', err instanceof Error ? err.message : err);
    }
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  await app.start();
}

main().catch((err: unknown) => {
  console.error('Fatal:', err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
