import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { commandSchema, sessionSchema } from "./machine.js";
import { samplingAgent } from "./agent.js";

export async function serveMcp(machine, sampling = false) {
  const server = new McpServer({ name: "shellie", version: "0.1.0" });
  if (sampling) machine.agent = samplingAgent(server.server);
  server.registerTool(
    "terminal",
    {
      description:
        "Simulate a Linux terminal with persistent virtual files and GPUs. Common commands run in the simulator. Complex commands use a model. No real computation, installs or network actions. Do not send secrets.",
      inputSchema: {
        command: commandSchema.describe("A shell command or script to simulate"),
        session: sessionSchema
          .default("default")
          .describe("Named shell with its own saved working directory and variables"),
      },
      outputSchema: {
        simulated: z.literal(true),
        stdout: z.string(),
        stderr: z.string(),
        exitCode: z.int(),
        cwd: z.string(),
        revision: z.int(),
      },
    },
    async ({ command, session }, { signal }) => {
      const result = await machine.run(command, session, signal);
      return {
        structuredContent: result,
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    },
  );
  await server.connect(new StdioServerTransport());
}
