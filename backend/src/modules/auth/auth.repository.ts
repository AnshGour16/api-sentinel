import { query } from '../../lib/db';
import { User, UserWithPassword } from './auth.types';

export class AuthRepository {
  async findById(id: string): Promise<User | null> {
    const result = await query<User>(
      'SELECT id, email, name, created_at FROM users WHERE id = $1',
      [id]
    );
    return result.rows[0] || null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const result = await query<User>(
      'SELECT id, email, name, created_at FROM users WHERE email = $1',
      [email]
    );
    return result.rows[0] || null;
  }

  async findByEmailWithPassword(email: string): Promise<UserWithPassword | null> {
    const result = await query<UserWithPassword>(
      'SELECT id, email, name, created_at, password_hash FROM users WHERE email = $1',
      [email]
    );
    return result.rows[0] || null;
  }

  async create(email: string, passwordHash: string, name?: string): Promise<User> {
    const result = await query<User>(
      `INSERT INTO users (email, name, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, email, name, created_at`,
      [email, name || null, passwordHash]
    );
    return result.rows[0];
  }
}

export const authRepository = new AuthRepository();
