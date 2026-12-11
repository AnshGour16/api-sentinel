import jwt, { SignOptions } from 'jsonwebtoken';
import { env } from '../../config/env';
import { ConflictError, NotFoundError, UnauthorizedError } from '../../lib/errors';
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from '../../utils/password';
import { AuthRepository, authRepository } from './auth.repository';
import {
  AuthResponse,
  AuthUser,
  LoginInput,
  RegisterInput,
  TokenPayload,
  User,
} from './auth.types';

export class AuthService {
  constructor(private readonly repo: AuthRepository = authRepository) {}

  generateToken(user: User): string {
    const payload: TokenPayload = {
      userId: user.id,
      email: user.email,
    };

    const options: SignOptions = {
      expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    };

    return jwt.sign(payload, env.JWT_SECRET, options);
  }

  verifyToken(token: string): TokenPayload {
    try {
      const decoded = jwt.verify(token, env.JWT_SECRET, {
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
      }) as TokenPayload;

      if (!decoded.userId || !decoded.email) {
        throw new UnauthorizedError('Malformed token payload');
      }
      return decoded;
    } catch (err: unknown) {
      if (err instanceof jwt.TokenExpiredError) {
        throw new UnauthorizedError('Authorization token has expired');
      }
      if (err instanceof jwt.JsonWebTokenError) {
        throw new UnauthorizedError('Invalid authorization token');
      }
      if (err instanceof UnauthorizedError) {
        throw err;
      }
      throw new UnauthorizedError('Authentication failed');
    }
  }

  async register(input: RegisterInput): Promise<AuthResponse> {
    const existing = await this.repo.findByEmail(input.email);
    if (existing) {
      throw new ConflictError('An account with this email already exists');
    }

    const passwordHash = await hashPassword(input.password);

    try {
      const user = await this.repo.create(input.email, passwordHash, input.name);
      return {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          createdAt: user.created_at.toISOString(),
        },
        token: this.generateToken(user),
      };
    } catch (err: unknown) {
      // Handle a concurrent registration for the same email.
      if (typeof err === 'object' && err !== null && 'code' in err && err.code === '23505') {
        throw new ConflictError('An account with this email already exists');
      }
      throw err;
    }
  }

  async login(input: LoginInput): Promise<AuthResponse> {
    const user = await this.repo.findByEmailWithPassword(input.email);

    // Always perform a scrypt verification to reduce account-enumeration
    // timing differences. The dummy hash is used when no account exists.
    const storedHash = user?.password_hash || DUMMY_PASSWORD_HASH;
    const passwordValid = await verifyPassword(input.password, storedHash);

    if (!user || !user.password_hash || !passwordValid) {
      throw new UnauthorizedError('Invalid email or password');
    }

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        createdAt: user.created_at.toISOString(),
      },
      token: this.generateToken(user),
    };
  }

  async getMe(userId: string): Promise<AuthUser> {
    const user = await this.repo.findById(userId);
    if (!user) {
      throw new NotFoundError('User profile not found');
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
    };
  }
}

export const authService = new AuthService();
