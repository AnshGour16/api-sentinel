import { PoolClient } from 'pg';
import { NotFoundError } from '../../lib/errors';
import { monitorsRepository } from '../monitors/monitors.repository';
import { CheckOutcome } from '../checks/checks.types';
import { incidentsRepository, IncidentsRepository } from './incidents.repository';
import {
  IncidentResponse,
  IncidentTransitionResult,
  toIncidentResponse,
} from './incidents.types';

export interface IncidentProcessingContext {
  client?: PoolClient;
  failureThreshold?: number;
  recoveryThreshold?: number;
  consecutiveFailures?: number;
  consecutiveSuccesses?: number;
}

export class IncidentsService {
  constructor(private readonly repo: IncidentsRepository = incidentsRepository) {}

  /**
   * Evaluates an outcome against the monitor's configured failure/recovery
   * policy. Callers that persist checks should pass the transaction client and
   * the monitor's freshly incremented counters so incident transitions commit
   * atomically with the check record.
   */
  async processCheckOutcome(
    monitorId: string,
    outcome: CheckOutcome,
    checkedAt: Date = new Date(),
    context: IncidentProcessingContext = {}
  ): Promise<IncidentTransitionResult> {
    const {
      client,
      failureThreshold = 1,
      recoveryThreshold = 1,
      consecutiveFailures = outcome === 'success' ? 0 : 1,
      consecutiveSuccesses = outcome === 'success' ? 1 : 0,
    } = context;

    const isHealthy = outcome === 'success';
    const activeIncident = await this.repo.findActiveByMonitorId(monitorId, client);

    if (isHealthy) {
      if (activeIncident && consecutiveSuccesses >= recoveryThreshold) {
        const resolved = await this.repo.resolveIncident(activeIncident.id, checkedAt, client);
        return {
          incident: resolved,
          transitionType: 'resolved',
        };
      }

      return {
        incident: null,
        transitionType: 'none',
      };
    }

    if (activeIncident) {
      const updated = await this.repo.incrementFailure(activeIncident.id, checkedAt, client);
      return {
        incident: updated,
        transitionType: 'updated',
      };
    }

    if (consecutiveFailures >= failureThreshold) {
      const opened = await this.repo.createIncident(monitorId, checkedAt, client);
      return {
        incident: opened,
        transitionType: 'opened',
      };
    }

    return {
      incident: null,
      transitionType: 'none',
    };
  }

  async getMonitorIncidents(
    monitorId: string,
    userId: string,
    limit = 50,
    offset = 0
  ): Promise<{ incidents: IncidentResponse[]; total: number }> {
    const monitor = await monitorsRepository.findByIdAndUserId(monitorId, userId);
    if (!monitor) {
      throw new NotFoundError(`Monitor with ID "${monitorId}" was not found`);
    }

    const { incidents, total } = await this.repo.findByMonitorId(monitorId, limit, offset);

    return {
      incidents: incidents.map(toIncidentResponse),
      total,
    };
  }
}

export const incidentsService = new IncidentsService();
