import { z } from "zod";

// Base schemas for reuse
const timestampSchema = z.string().datetime();

const portSchema = z.object({
  IP: z.string().optional(),
  PrivatePort: z.number(),
  PublicPort: z.number().optional(),
  Type: z.string(),
});

// TunnelOriginRequest schema
export const tunnelOriginRequestSchema = z.object({
  connectTimeout: z.number().optional(),
  disableChunkedEncoding: z.boolean().optional(),
  http2Origin: z.boolean().optional(),
  httpHostHeader: z.string().optional(),
  keepAliveConnections: z.number().optional(),
  keepAliveTimeout: z.number().optional(),
  noHappyEyeballs: z.boolean().optional(),
  noTLSVerify: z.boolean().optional(),
  originServerName: z.string().optional(),
  proxyType: z.string().optional(),
  tcpKeepAlive: z.number().optional(),
  tlsTimeout: z.number().optional(),
  access: z
    .object({
      required: z.boolean().optional(),
      teamName: z.string(),
      audTag: z.array(z.string()),
    })
    .optional(),
});

// Base tunnel schema with common properties
const baseTunnelSchema = z.object({
  hostname: z.string(),
  service: z.string(),
});

export const tunnelConfigSchema = baseTunnelSchema.extend({
  originRequest: tunnelOriginRequestSchema.optional(),
});

export const customContainerInfoSchema = z.object({
  Names: z.array(z.string()),
  Image: z.string(),
  State: z.string(),
  Status: z.string(),
  NetworkSettings: z.any(),
  Ports: z.array(portSchema).optional(),
  Labels: z.record(z.string()).optional(),
  Mounts: z.array(z.any()).optional(),
  created: timestampSchema,
});

// Tunnel record schema with common properties
const baseTunnelRecordSchema = baseTunnelSchema.extend({
  lastSync: timestampSchema,
});

// Create a separate schema for tunnel updates
export const tunnelUpdateSchema = baseTunnelSchema.extend({
  tunnelId: z.string(),
  configStatus: z.string(),
  dnsStatus: z.string().optional(),
  originRequest: tunnelOriginRequestSchema.optional(),
  accessAppId: z.string().optional(),
  accessAud: z.string().optional(),
  accessOwned: z.boolean().optional(),
});

// Domain record schema
const domainRecordSchema = z.object({
  hostname: z.string(),
  target: z.string(),
  lastSync: timestampSchema,
  status: z.string(),
});

// Tunnel record schema extends base with additional fields
const tunnelRecordSchema = baseTunnelRecordSchema.extend({
  tunnelId: z.string(),
  dnsStatus: z.string().optional(),
  configStatus: z.string(),
  // Cloudflare Access application protecting this hostname. accessOwned is
  // true only for apps TunnelDock created itself; only those are ever
  // updated or deleted.
  accessAppId: z.string().optional(),
  accessAud: z.string().optional(),
  accessOwned: z.boolean().optional(),
});

// Docker label configuration schemas
export const dockerServiceSchema = z.object({
  protocol: z.string().default('http'),
  port: z.number().optional(),
  path: z.string().optional()
});

export const dockerAccessLabelSchema = z.object({
  enabled: z.boolean().optional(),
  policies: z.array(z.string()).optional(),
  name: z.string().optional(),
  sessionDuration: z.string().optional(),
  idps: z.array(z.string()).optional(),
  instantAuth: z.boolean().optional()
});

export const dockerLabelConfigSchema = z.object({
  hostname: z.string().optional(),
  assign: z.boolean().optional(),
  service: dockerServiceSchema.optional(),
  originRequest: tunnelOriginRequestSchema.optional(),
  access: dockerAccessLabelSchema.optional()
});

// Resolved Cloudflare Access settings for one container (labels + env defaults)
export const accessConfigSchema = z.object({
  enabled: z.boolean(),
  policyIds: z.array(z.string()),
  name: z.string(),
  sessionDuration: z.string(),
  // Identity provider IDs allowed for the app. Empty = all IdPs accepted.
  allowedIdps: z.array(z.string()),
  // "Apply instant authentication" (auto_redirect_to_identity). Only
  // possible with exactly one allowed IdP.
  instantAuth: z.boolean()
});

export const dockerTunnelConfigSchema = z.object({
  containerName: z.string(),
  hostname: z.string(),
  port: z.number(),
  service: z.string(),
  originRequest: tunnelOriginRequestSchema.optional(),
  access: accessConfigSchema
});

// Main data schema
export const tunnelDockDataSchema = z.object({
  timestamp: timestampSchema,
  containers: z.array(customContainerInfoSchema),
  tunnels: z.record(tunnelRecordSchema),
  domains: z.record(domainRecordSchema),
});

// Type exports
export type TunnelOriginRequest = z.infer<typeof tunnelOriginRequestSchema>;
export type TunnelConfig = z.infer<typeof tunnelConfigSchema>;
export type CustomContainerInfo = z.infer<typeof customContainerInfoSchema>;
export type TunnelDockData = z.infer<typeof tunnelDockDataSchema>;
export type TunnelUpdate = z.infer<typeof tunnelUpdateSchema>;

// Additional type exports
export type DockerServiceConfig = z.infer<typeof dockerServiceSchema>;
export type DockerLabelConfig = z.infer<typeof dockerLabelConfigSchema>;
export type DockerTunnelConfig = z.infer<typeof dockerTunnelConfigSchema>;
export type AccessConfig = z.infer<typeof accessConfigSchema>;
