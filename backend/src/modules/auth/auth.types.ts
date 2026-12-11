export interface User {
  id: string;
  email: string;
  name: string | null;
  created_at: Date;
}

export interface UserWithPassword extends User {
  password_hash: string | null;
}

export interface AuthUser {
  id: string;
  email: string;
  name?: string | null;
}

export interface TokenPayload {
  userId: string;
  email: string;
  iat?: number;
  exp?: number;
  iss?: string;
  aud?: string | string[];
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface RegisterInput {
  email: string;
  password: string;
  name?: string;
}

export interface AuthResponse {
  user: {
    id: string;
    email: string;
    name: string | null;
    createdAt: string;
  };
  token: string;
}
