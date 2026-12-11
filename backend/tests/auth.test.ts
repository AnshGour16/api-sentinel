import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { authRepository } from '../src/modules/auth/auth.repository';
import { authService } from '../src/modules/auth/auth.service';
import jwt from 'jsonwebtoken';
import { env } from '../src/config/env';
import { hashPassword, verifyPassword } from '../src/utils/password';
import { User } from '../src/modules/auth/auth.types';

const TEST_PASSWORD = 'CorrectHorseBattery42';

describe('Auth Module & Authentication Middleware', () => {
  const mockUser: User = {
    id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    email: 'developer@example.com',
    name: 'Test Developer',
    created_at: new Date('2026-01-01T00:00:00Z'),
  };

  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await hashPassword(TEST_PASSWORD);
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('POST /api/v1/auth/register', () => {
    it('creates an account with a scrypt password hash and returns a token', async () => {
      vi.spyOn(authRepository, 'findByEmail').mockResolvedValue(null);
      const createSpy = vi
        .spyOn(authRepository, 'create')
        .mockImplementation(async (email, hash, name) => ({
          id: mockUser.id,
          email,
          name: name || null,
          created_at: mockUser.created_at,
        }));

      const response = await request(app).post('/api/v1/auth/register').send({
        email: 'Developer@Example.com',
        password: TEST_PASSWORD,
        name: 'Test Developer',
      });

      expect(response.status).toBe(201);
      expect(response.body).toHaveProperty('token');
      expect(response.body.user).toEqual({
        id: mockUser.id,
        email: mockUser.email,
        name: mockUser.name,
        createdAt: mockUser.created_at.toISOString(),
      });

      // The plaintext password must never reach the repository or response.
      expect(JSON.stringify(response.body)).not.toContain(TEST_PASSWORD);

      expect(createSpy).toHaveBeenCalledWith(
        mockUser.email,
        expect.stringMatching(/^scrypt\$/),
        'Test Developer'
      );

      const storedHash = createSpy.mock.calls[0][1];
      await expect(verifyPassword(TEST_PASSWORD, storedHash)).resolves.toBe(true);
      await expect(verifyPassword('WrongPassword999', storedHash)).resolves.toBe(false);
    });

    it('returns 409 CONFLICT when the email is already registered', async () => {
      vi.spyOn(authRepository, 'findByEmail').mockResolvedValue(mockUser);

      const response = await request(app).post('/api/v1/auth/register').send({
        email: mockUser.email,
        password: TEST_PASSWORD,
      });

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('CONFLICT');
    });

    it('returns 400 VALIDATION_ERROR for a weak password', async () => {
      const response = await request(app).post('/api/v1/auth/register').send({
        email: 'weak@example.com',
        password: 'short',
      });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('POST /api/v1/auth/login', () => {
    it('returns 200 and issues a JWT token for valid credentials', async () => {
      vi.spyOn(authRepository, 'findByEmailWithPassword').mockResolvedValue({
        ...mockUser,
        password_hash: passwordHash,
      });

      const response = await request(app).post('/api/v1/auth/login').send({
        email: 'developer@example.com',
        password: TEST_PASSWORD,
      });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('token');
      expect(response.body).toHaveProperty('user');
      expect(response.body.user).toEqual({
        id: mockUser.id,
        email: mockUser.email,
        name: mockUser.name,
        createdAt: mockUser.created_at.toISOString(),
      });

      const decoded = jwt.verify(response.body.token, env.JWT_SECRET, {
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
      }) as jwt.JwtPayload;

      expect(decoded.userId).toBe(mockUser.id);
      expect(decoded.email).toBe(mockUser.email);
      expect(decoded.iss).toBe(env.JWT_ISSUER);
      expect(decoded.aud).toBe(env.JWT_AUDIENCE);
    });

    it('returns 401 for an incorrect password without revealing account existence', async () => {
      vi.spyOn(authRepository, 'findByEmailWithPassword').mockResolvedValue({
        ...mockUser,
        password_hash: passwordHash,
      });

      const response = await request(app).post('/api/v1/auth/login').send({
        email: mockUser.email,
        password: 'WrongPassword999',
      });

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHORIZED');
      expect(response.body.error.message).toBe('Invalid email or password');
    });

    it('returns 401 for an unknown account using the same generic error', async () => {
      vi.spyOn(authRepository, 'findByEmailWithPassword').mockResolvedValue(null);

      const response = await request(app).post('/api/v1/auth/login').send({
        email: 'nobody@example.com',
        password: TEST_PASSWORD,
      });

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHORIZED');
      expect(response.body.error.message).toBe('Invalid email or password');
    });

    it('returns 401 for an existing account that has no password set', async () => {
      vi.spyOn(authRepository, 'findByEmailWithPassword').mockResolvedValue({
        ...mockUser,
        password_hash: null,
      });

      const response = await request(app).post('/api/v1/auth/login').send({
        email: mockUser.email,
        password: TEST_PASSWORD,
      });

      expect(response.status).toBe(401);
      expect(response.body.error.message).toBe('Invalid email or password');
    });

    it('returns 400 VALIDATION_ERROR when email is invalid', async () => {
      const response = await request(app).post('/api/v1/auth/login').send({
        email: 'not-an-email',
        password: TEST_PASSWORD,
      });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
      expect(response.body.error.message).toContain('Invalid login credentials');
    });

    it('returns 400 VALIDATION_ERROR when password is missing', async () => {
      const response = await request(app).post('/api/v1/auth/login').send({
        email: mockUser.email,
      });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('GET /api/v1/auth/me', () => {
    it('returns 200 and profile when authenticated with valid Bearer token', async () => {
      vi.spyOn(authRepository, 'findById').mockResolvedValue(mockUser);
      const token = authService.generateToken(mockUser);

      const response = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.user).toEqual({
        id: mockUser.id,
        email: mockUser.email,
        name: mockUser.name,
      });
    });

    it('returns 401 UNAUTHORIZED when Authorization header is missing', async () => {
      const response = await request(app).get('/api/v1/auth/me');

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHORIZED');
      expect(response.body.error.message).toContain('Authorization header');
    });

    it('returns 401 UNAUTHORIZED when Bearer token is invalid or tampered', async () => {
      const response = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', 'Bearer invalid.tampered.token');

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHORIZED');
      expect(response.body.error.message).toContain('Invalid authorization token');
    });

    it('returns 401 UNAUTHORIZED when token has expired', async () => {
      const expiredToken = jwt.sign(
        { userId: mockUser.id, email: mockUser.email },
        env.JWT_SECRET,
        {
          expiresIn: '-1s',
          issuer: env.JWT_ISSUER,
          audience: env.JWT_AUDIENCE,
        }
      );

      const response = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${expiredToken}`);

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHORIZED');
      expect(response.body.error.message).toContain('expired');
    });

    it('rejects tokens issued for a different audience', async () => {
      const foreignToken = jwt.sign(
        { userId: mockUser.id, email: mockUser.email },
        env.JWT_SECRET,
        { expiresIn: '5m', issuer: env.JWT_ISSUER, audience: 'some-other-service' }
      );

      const response = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${foreignToken}`);

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHORIZED');
    });
  });
});
