import pino from "pino";

const prettyPrint = process.env.NODE_ENV !== "production";

export default function logger(name: string) {
  return pino({
    name: `lucky:${name}`,
    transport: prettyPrint
      ? {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "SYS:standard",
          },
        }
      : undefined,
  });
}