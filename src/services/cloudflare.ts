import { default as Cloudflare } from "cloudflare";
import { TunnelConfig } from "../types";
import { AccessConfig } from "../schemas";
import { logger } from "../utils/logger";

export interface AccessAppResult {
  appId: string;
  aud: string;
  // true if TunnelDock created/manages this app, false for a foreign app
  // that already protects the hostname (never modified or deleted).
  owned: boolean;
}

export class CloudflareService {
  private cloudflare: Cloudflare;
  private accountId: string;
  private zoneId: string;
  private domain: string;

  constructor() {
    this.cloudflare = new Cloudflare({
      apiEmail: process.env.CF_API_EMAIL || "",
      apiToken: process.env.CF_API_TOKEN || "",
    });
    this.accountId = process.env.CF_ACCOUNT_ID || "";
    this.zoneId = process.env.CF_ZONE_ID || "";
    this.domain = "";
  }

  async initialize(): Promise<void> {
    try {
      logger.info("Starting Cloudflare service initialization...");

      logger.debug("Validating account credentials...");
      // Validate credentials
      const account = await this.cloudflare.accounts.get({
        account_id: this.accountId,
      });
      if (!account) {
        throw new Error("Invalid Cloudflare account credentials");
      }
      logger.debug("Account credentials validated successfully");

      // Get zone details
      logger.debug("Fetching zone details...");
      const zone = await this.cloudflare.zones.get({
        zone_id: this.zoneId,
      });
      if (!zone) {
        throw new Error("Invalid zone ID");
      }
      this.domain = zone.name;
      logger.debug(
        { zoneName: zone.name },
        "Zone details fetched successfully"
      );

      // Verify tunnel exists
      logger.debug("Verifying tunnel...");
      const tunnel = await this.cloudflare.zeroTrust.tunnels.get(
        process.env.CF_TUNNEL_ID || "",
        { account_id: this.accountId }
      );
      if (!tunnel) {
        throw new Error("Invalid tunnel ID");
      }
      logger.debug("Tunnel verified successfully");

      logger.info(
        {
          account: account.name,
          zone: zone.name,
          tunnel: tunnel.name,
        },
        "Cloudflare service initialized successfully"
      );
    } catch (error: any) {
      logger.error({ err: error }, "Failed to initialize Cloudflare service");
      throw new Error(`Cloudflare initialization failed: ${error.message}`);
    }
  }

  getDomain(): string {
    return this.domain;
  }

  async manageDNSRecord(hostname: string, tunnelId: string): Promise<string> {
    try {
      logger.info({ hostname }, `Managing DNS record`);
      const subdomain = hostname.split(".")[0];
      const target = `${tunnelId}.cfargotunnel.com`;

      const records = await this.cloudflare.dns.records.list({
        zone_id: this.zoneId,
        name: {
          exact: hostname,
        },
        type: "CNAME",
      });

      let status = "";
      if (records.result && records.result.length > 0) {
        const existingRecord = records.result[0];
        if (existingRecord.content !== target) {
          logger.info({ hostname }, `Updating existing record`);
          await this.cloudflare.dns.records.update(existingRecord.id, {
            zone_id: this.zoneId,
            content: target,
            name: subdomain,
            type: "CNAME",
            proxied: true,
          });
          status = "updated";
          logger.info({ hostname }, `Successfully updated DNS record`);
        } else {
          status = "unchanged";
          logger.info(
            { hostname },
            `No changes needed, record already correct`
          );
        }
      } else {
        logger.info({ hostname }, `Creating new record`);
        await this.cloudflare.dns.records.create({
          zone_id: this.zoneId,
          content: target,
          name: subdomain,
          type: "CNAME",
          proxied: true,
        });
        status = "created";
        logger.info({ hostname }, `Successfully created DNS record`);
      }

      return status;
    } catch (error) {
      logger.error({ err: error, hostname }, `Error managing DNS record`);
      throw error;
    }
  }

  async updateTunnelConfig(
    tunnelId: string,
    config: TunnelConfig
  ): Promise<void> {
    try {
      logger.info(
        { hostname: config.hostname, service: config.service },
        `Updating tunnel configuration`
      );

      const currentConfig =
        await this.cloudflare.zeroTrust.tunnels.configurations.get(tunnelId, {
          account_id: this.accountId,
        });

      const defaultOriginRequest = {
        connectTimeout: 0,
        disableChunkedEncoding: false,
        http2Origin: false,
        noTLSVerify: false,
        tcpKeepAlive: 30,
      };

      // Get current ingress rules or initialize with default catch-all
      let ingressRules = currentConfig.config?.ingress || [
        { service: "http_status:404", hostname: "*" },
      ];

      // Find if there's an existing rule for this hostname
      const existingRuleIndex = ingressRules.findIndex(
        (rule) => rule.hostname === config.hostname
      );

      const newRule = {
        hostname: config.hostname,
        service: config.service,
        originRequest: {
          ...defaultOriginRequest,
          ...config.originRequest,
        },
      };

      if (existingRuleIndex !== -1) {
        // Update existing rule
        ingressRules[existingRuleIndex] = newRule;
      } else {
        // Add new rule before the catch-all rule
        ingressRules.splice(ingressRules.length - 1, 0, newRule);
      }

      const tunnelConfig = {
        account_id: this.accountId,
        config: {
          ingress: ingressRules,
        },
      };

      logger.debug(
        { tunnelConfig },
        "Sending tunnel configuration to Cloudflare"
      );

      await this.cloudflare.zeroTrust.tunnels.configurations.update(
        tunnelId,
        tunnelConfig
      );

      logger.info(
        { hostname: config.hostname },
        `Successfully updated tunnel configuration`
      );
    } catch (error) {
      logger.error(
        { err: error, hostname: config.hostname },
        `Error updating tunnel configuration`
      );
      throw error;
    }
  }

  async deleteTunnelConfig(hostname: string, tunnelId: string): Promise<void> {
    try {
      logger.info({ hostname }, "Deleting tunnel configuration");

      // First, find and remove the DNS record
      const records = await this.cloudflare.dns.records.list({
        zone_id: this.zoneId,
        name: {
          exact: hostname,
        },
        type: "CNAME",
      });
      if (records.result && records.result.length > 0) {
        const record = records.result[0];
        await this.cloudflare.dns.records.delete(record.id, {
          zone_id: this.zoneId,
        });
        logger.debug({ hostname }, "DNS record deleted");
      } else {
        logger.debug({ hostname }, "No DNS record found to delete");
      }

      // Then remove the tunnel ingress configuration
      const currentConfig =
        await this.cloudflare.zeroTrust.tunnels.configurations.get(tunnelId, {
          account_id: this.accountId,
        });

      let ingressRules = currentConfig.config?.ingress || [];

      // Filter out the rule for this hostname
      ingressRules = ingressRules.filter((rule) => rule.hostname !== hostname);

      // Cloudflare represents the catch-all rule with an empty/missing
      // hostname, never "*". Separate it out and make sure it's always
      // last, regardless of where it appeared in the array returned by
      // the API -- otherwise a stray "*" catch-all gets appended after
      // the real one, leaving the real catch-all in a non-last position,
      // which the API rejects (400 "will match every hostname, meaning
      // the rules which follow it will never be triggered").
      const namedRules = ingressRules.filter((rule) => rule.hostname);
      const catchAll =
        ingressRules.find((rule) => !rule.hostname) ||
        // The SDK types require hostname, but the API's catch-all has none.
        ({ service: "http_status:404" } as (typeof ingressRules)[number]);
      ingressRules = [...namedRules, catchAll];

      const tunnelConfig = {
        account_id: this.accountId,
        config: {
          ingress: ingressRules,
        },
      };

      await this.cloudflare.zeroTrust.tunnels.configurations.update(
        tunnelId,
        tunnelConfig
      );

      logger.info(
        { hostname },
        "Successfully deleted tunnel configuration and DNS record"
      );
    } catch (error) {
      logger.error(
        { err: error, hostname },
        "Error deleting tunnel configuration"
      );
      throw error;
    }
  }
  /**
   * Make sure a Cloudflare Access application (type self_hosted) protects
   * the hostname. Called BEFORE the ingress rule and DNS record are created,
   * so a hostname is never published without Access (fail closed).
   *
   * - An app TunnelDock created earlier (knownAppId) is updated in place.
   * - A foreign app on the same hostname is left untouched; only its aud is
   *   returned so the ingress rule can still validate Access tokens.
   * - Otherwise a new app is created with the given reusable policy IDs.
   */
  async ensureAccessApp(
    hostname: string,
    access: AccessConfig,
    knownAppId?: string
  ): Promise<AccessAppResult> {
    const existing: any[] = [];
    for await (const app of this.cloudflare.zeroTrust.access.applications.list({
      account_id: this.accountId,
      domain: hostname,
    })) {
      const a = app as any;
      const destinations: any[] = a.destinations || [];
      if (
        a.domain === hostname ||
        destinations.some((d) => d?.uri === hostname)
      ) {
        existing.push(a);
      }
    }

    const owned = knownAppId
      ? existing.find((app) => app.id === knownAppId)
      : undefined;
    const foreign = existing.find((app) => app.id !== knownAppId);

    if (!owned && foreign) {
      logger.warn(
        { hostname, appName: foreign.name },
        "Hostname is already protected by an Access application not managed by TunnelDock, leaving it untouched"
      );
      if (!foreign.aud) {
        throw new Error(`Foreign Access application for ${hostname} has no aud`);
      }
      return { appId: foreign.id, aud: foreign.aud, owned: false };
    }

    if (access.policyIds.length === 0) {
      throw new Error(
        "No Access policy configured (CF_ACCESS_POLICY_IDS or tunneldock.access.policies), refusing to publish without Access"
      );
    }

    const params = {
      account_id: this.accountId,
      type: "self_hosted",
      domain: hostname,
      name: access.name,
      session_duration: access.sessionDuration,
      policies: access.policyIds,
      // Setting allowed_idps turns "Accept all available identity
      // providers" off and allows only these IdPs.
      ...(access.allowedIdps.length > 0
        ? { allowed_idps: access.allowedIdps }
        : {}),
      // "Apply instant authentication": skip the IdP selection page.
      auto_redirect_to_identity: access.instantAuth,
    };

    let app: any;
    if (owned) {
      logger.info({ hostname, appName: access.name }, "Updating Access application");
      app = await this.cloudflare.zeroTrust.access.applications.update(
        owned.id,
        params
      );
    } else {
      logger.info({ hostname, appName: access.name }, "Creating Access application");
      app = await this.cloudflare.zeroTrust.access.applications.create(params);
    }

    if (!app?.id || !app?.aud) {
      throw new Error(`Access application for ${hostname} returned no id/aud`);
    }
    logger.info({ hostname, appName: access.name }, "Access application ready");
    return { appId: app.id, aud: app.aud, owned: true };
  }

  /**
   * Delete an Access application TunnelDock created. Must only be called
   * AFTER the ingress rule and DNS record are gone. A missing app (404)
   * counts as deleted.
   */
  async deleteAccessApp(appId: string, hostname: string): Promise<void> {
    try {
      await this.cloudflare.zeroTrust.access.applications.delete(appId, {
        account_id: this.accountId,
      });
      logger.info({ hostname }, "Deleted Access application");
    } catch (error: any) {
      if (error?.status === 404) {
        logger.info({ hostname }, "Access application already gone");
        return;
      }
      logger.error({ err: error, hostname }, "Error deleting Access application");
      throw error;
    }
  }
}
