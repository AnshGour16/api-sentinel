import { describe, expect, it } from 'vitest';
import {
  redactHeaders,
  redactObject,
  redactUrl,
  redactValue,
  REDACTED,
} from '../src/utils/redact';

describe('Redaction Utilities', () => {
  describe('redactUrl', () => {
    it('masks embedded credentials', () => {
      const result = redactUrl('https://admin:supersecret@api.example.com/health');
      expect(result).not.toContain('supersecret');
      expect(result).not.toContain('admin:');
      // URL serialization percent-encodes the marker brackets.
      expect(result).toContain('REDACTED');
    });

    it('masks sensitive query parameters while preserving safe ones', () => {
      const result = redactUrl(
        'https://api.example.com/health?token=abc123&api_key=secret&page=2&signature=sig'
      );

      expect(result).not.toContain('abc123');
      expect(result).not.toContain('secret');
      expect(result).not.toContain('signature=sig');
      expect(result).toContain('page=2');
      expect(result).toContain('REDACTED');
    });

    it('handles non-URL strings defensively', () => {
      const result = redactUrl('not a url ?password=secret&other=visible');
      expect(result).not.toContain('secret');
      expect(result).toContain('visible');
    });

    it('caps excessively long values', () => {
      const longUrl = `https://example.com/${'a'.repeat(5000)}`;
      expect(redactUrl(longUrl).length).toBeLessThan(1100);
    });
  });

  describe('redactHeaders', () => {
    it('masks authorization, cookies, and api keys', () => {
      const result = redactHeaders({
        authorization: 'Bearer abc.def.ghi',
        cookie: 'session=secret',
        'x-api-key': 'secret-key',
        accept: 'application/json',
      });

      expect(result.authorization).toBe(REDACTED);
      expect(result.cookie).toBe(REDACTED);
      expect(result['x-api-key']).toBe(REDACTED);
      expect(result.accept).toBe('application/json');
    });

    it('returns an empty object when headers are missing', () => {
      expect(redactHeaders(undefined)).toEqual({});
    });
  });

  describe('redactValue / redactObject', () => {
    it('recursively masks sensitive keys', () => {
      const result = redactObject({
        monitorId: 'monitor-1',
        targetUrl: 'https://example.com',
        request: {
          password: 'hunter2',
          token: 'abc',
          keep: 'visible',
        },
        credentials: {
          password: 'hunter2',
        },
      }) as any;

      expect(result.monitorId).toBe('monitor-1');
      expect(result.request.password).toBe(REDACTED);
      expect(result.request.token).toBe(REDACTED);
      expect(result.request.keep).toBe('visible');
      // A container key that is itself sensitive is redacted wholesale.
      expect(result.credentials).toBe(REDACTED);
    });

    it('serializes errors without leaking arbitrary properties', () => {
      const result = redactValue('error', new Error('connection failed')) as any;
      expect(result.message).toBe('connection failed');
      expect(result.name).toBe('Error');
    });

    it('limits recursion depth', () => {
      const nested: Record<string, unknown> = {};
      let cursor = nested;
      for (let i = 0; i < 10; i++) {
        cursor.next = {};
        cursor = cursor.next as Record<string, unknown>;
      }

      const result = JSON.stringify(redactValue('root', nested));
      expect(result).toContain('[MAX_DEPTH]');
      expect(result.length).toBeLessThan(1000);
    });
  });
});
