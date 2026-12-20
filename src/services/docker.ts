import Docker from "dockerode";
import { 
  CustomContainerInfo, 
  DockerLabelConfig, 
  DockerTunnelConfig,
  AccessConfig,
  dockerLabelConfigSchema,
  dockerTunnelConfigSchema,
  TunnelOriginRequest
} from "../schemas";
import { logger } from "../utils/logger";

export class DockerService {
  private docker: Docker;
  private domain: string;

  // Type-safe parser configuration
  // `access` is managed by TunnelDock itself (Cloudflare Access) and can't be
  // set through originRequest labels.
  private static originRequestParsers: Record<Exclude<keyof TunnelOriginRequest, 'access'>, (value: string) => any> = {
    http2Origin: (value) => value.toLowerCase() === 'true',
    noTLSVerify: (value) => value.toLowerCase() === 'true',
    disableChunkedEncoding: (value) => value.toLowerCase() === 'true',
    noHappyEyeballs: (value) => value.toLowerCase() === 'true',
    connectTimeout: (value) => parseInt(value),
    keepAliveConnections: (value) => parseInt(value),
    keepAliveTimeout: (value) => parseInt(value),
    tcpKeepAlive: (value) => parseInt(value),
    tlsTimeout: (value) => parseInt(value),
    httpHostHeader: (value) => value,
    originServerName: (value) => value,
    proxyType: (value) => value
  };

  constructor(domain: string) {
    this.docker = new Docker();
    this.domain = domain;
  }

  static splitList(value: string | undefined): string[] {
    return (value || '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }

  /**
   * Resolve Cloudflare Access settings for a container: labels win over env
   * defaults. Access is on unless TUNNELDOCK_ACCESS_DEFAULT=false or the
   * container sets tunneldock.access.enabled=false.
   */
  private resolveAccessConfig(
    labelConfig: DockerLabelConfig,
    containerName: string,
    emitLogs: boolean
  ): AccessConfig {
    const defaultEnabled =
      (process.env.TUNNELDOCK_ACCESS_DEFAULT || 'true').toLowerCase() !== 'false';
    const access = labelConfig.access || {};
    const labelPolicies = access.policies || [];
    const labelIdps = access.idps || [];
    const allowedIdps = labelIdps.length > 0
      ? labelIdps
      : DockerService.splitList(process.env.CF_ACCESS_ALLOWED_IDPS);
    // Default: instant authentication on when exactly one IdP is allowed.
    const envInstantAuth = process.env.CF_ACCESS_INSTANT_AUTH;
    const wantInstantAuth =
      access.instantAuth ??
      (envInstantAuth ? envInstantAuth.toLowerCase() === 'true' : allowedIdps.length === 1);
    if (emitLogs && wantInstantAuth && allowedIdps.length !== 1) {
      logger.warn(
        { containerName, allowedIdps: allowedIdps.length },
        'Instant authentication needs exactly one allowed identity provider, disabling it'
      );
    }
    return {
      enabled: access.enabled ?? defaultEnabled,
      policyIds: labelPolicies.length > 0
        ? labelPolicies
        : DockerService.splitList(process.env.CF_ACCESS_POLICY_IDS),
      name: access.name || containerName,
      sessionDuration:
        access.sessionDuration || process.env.CF_ACCESS_SESSION_DURATION || '24h',
      allowedIdps,
      instantAuth: wantInstantAuth && allowedIdps.length === 1,
    };
  }

  async getContainerInfo(): Promise<CustomContainerInfo[]> {
    const containers = await this.docker.listContainers({ all: true });
    return containers.map((container) => ({
      ...container,
      created: new Date(container.Created * 1000).toISOString(),
    }));
  }

  private parseDotNotationLabels(labels: Record<string, string>): DockerLabelConfig {
    const config: DockerLabelConfig = {
      originRequest: {}  // Initialize with empty object to avoid undefined
    };

    for (const [key, value] of Object.entries(labels)) {
      if (!key.startsWith('tunneldock.')) continue;

      const path = key.split('.');
      if (path.length < 2) continue;

      switch (path[1]) {
        case 'hostname':
          config.hostname = value;
          break;
        case 'assign':
          config.assign = value.toLowerCase() === 'true';
          break;
        case 'service':
          if (!config.service) config.service = { protocol: 'http' };
          if (path.length < 3) continue;
          
          switch (path[2]) {
            case 'protocol':
              config.service.protocol = value;
              break;
            case 'port':
              config.service.port = parseInt(value);
              break;
            case 'path':
              config.service.path = value;
              break;
          }
          break;
        case 'originRequest':
          if (path.length < 3) continue;
          const setting = path[2] as Exclude<keyof TunnelOriginRequest, 'access'>;
          const parser = DockerService.originRequestParsers[setting];
          
          if (parser && config.originRequest) {
            config.originRequest[setting] = parser(value);
          }
          break;
        case 'access':
          if (path.length < 3) continue;
          if (!config.access) config.access = {};
          switch (path[2]) {
            case 'enabled':
              config.access.enabled = value.toLowerCase() === 'true';
              break;
            case 'policies':
              config.access.policies = DockerService.splitList(value);
              break;
            case 'name':
              config.access.name = value;
              break;
            case 'sessionDuration':
              config.access.sessionDuration = value;
              break;
            case 'idps':
              config.access.idps = DockerService.splitList(value);
              break;
            case 'instantAuth':
              config.access.instantAuth = value.toLowerCase() === 'true';
              break;
          }
          break;
      }
    }

    return dockerLabelConfigSchema.parse(config);
  }

  async shouldManageTunnel(
    container: CustomContainerInfo,
    previousState?: string,
    emitLogs: boolean = true
  ): Promise<{
    shouldManage: boolean;
    config?: DockerTunnelConfig;
  }> {
    const labels = container.Labels || {};
    const config = this.parseDotNotationLabels(labels);

    if (!config.assign) {
      return { shouldManage: false };
    }

    const containerName = container.Names[0].replace("/", "");
    let hostname: string;
    
    let domainWasAppended = false;
    if (config.hostname) {
      if (!config.hostname.endsWith(this.domain)) {
        hostname = `${config.hostname}.${this.domain}`;
        domainWasAppended = true;
      } else {
        hostname = config.hostname;
      }
    } else {
      hostname = `${containerName}.${this.domain}`;
    }

    const port = config.service?.port || container.Ports?.[0]?.PublicPort || 80;
    const protocol = config.service?.protocol || 'http';
    const path = config.service?.path || '';

    let service = `${protocol}://${containerName}:${port}`;
    if (path) {
      service += path.startsWith('/') ? path : `/${path}`;
    }

    if (previousState !== container.State && container.State === "running") {
      if (domainWasAppended && emitLogs) {
        logger.warn({ originalHostname: config.hostname, newHostname: hostname },
          'Custom hostname did not include domain, appending domain');
      }
      const tunnelConfig = dockerTunnelConfigSchema.parse({
        containerName,
        hostname,
        port,
        service,
        originRequest: config.originRequest,
        access: this.resolveAccessConfig(config, containerName, emitLogs)
      });

      return {
        shouldManage: true,
        config: tunnelConfig
      };
    }

    return { shouldManage: false };
  }
}