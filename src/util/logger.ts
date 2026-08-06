import fs from 'node:fs';
import path from 'node:path';
import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';

export type AppLogger = winston.Logger;

let logger: AppLogger | null = null;

export interface LoggerOptions {
  logDir?: string;
  storLogDays?: number;
  consoleLevel?: string;
  fileLevel?: string;
}

export function createLogger(options: LoggerOptions = {}): AppLogger {
  const logDir = options.logDir || path.join(__dirname, '..', '..', 'logs');
  const storLogDays = options.storLogDays === undefined ? 30 : Number(options.storLogDays);

  const formats = winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.printf(({ timestamp, level, message, stack }) => {
      const line = `${timestamp} [${level}] ${message}`;
      return stack ? `${line}\n${stack}` : line;
    }),
  );

  const transports: winston.transport[] = [
    new winston.transports.Console({
      level: options.consoleLevel || 'info',
      format: winston.format.combine(winston.format.colorize(), formats),
    }),
  ];

  // 0 = console only; no log files.
  if (storLogDays > 0) {
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
    transports.push(
      new DailyRotateFile({
        dirname: logDir,
        filename: 'midea2mqtt-%DATE%.log',
        datePattern: 'YYYY-MM-DD',
        maxFiles: `${storLogDays}d`,
        level: options.fileLevel || 'debug',
        format: formats,
      }),
    );
  }

  logger = winston.createLogger({
    level: 'debug',
    transports,
  });

  return logger;
}

export function getLogger(): AppLogger {
  if (!logger) {
    return createLogger();
  }
  return logger;
}
