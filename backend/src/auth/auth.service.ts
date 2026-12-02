import { createHash, randomUUID } from 'crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { UserService } from '../users/user.service';
import * as bcrypt from 'bcrypt';
import type { StringValue } from 'ms';
import { JwtPayload } from './types/jwt-payload.interface';
import { RegisterDto } from './dto/register.dto';
import { Actor } from '../common/types/actor.type';

const REFRESH_EXPIRES_IN: StringValue =
  (process.env.JWT_REFRESH_EXPIRES_IN as StringValue) || '7d';

@Injectable()
export class AuthService {
  constructor(
    private jwtService: JwtService,
    private prisma: PrismaService,
    private userService: UserService,
  ) {}

  async register(dto: RegisterDto) {
    return this.userService.create({
      email: dto.email,
      password: dto.password,
    });
  }

  async login(email: string, password: string) {
    const user = await this.userService.findByEmail(email);

    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const payload = { sub: user.id, email: user.email };

    const token = this.jwtService.sign(payload);

    const refreshToken = this.jwtService.sign(
      { ...payload, jti: randomUUID() },
      {
        secret: process.env.JWT_REFRESH_SECRET,
        expiresIn: REFRESH_EXPIRES_IN,
      },
    );

    const refreshTokenDigest = this.digestRefreshToken(refreshToken);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        refreshToken: refreshTokenDigest,
      },
    });

    return {
      access_token: token,
      refresh_token: refreshToken,
    };
  }

  async refresh(refreshToken: string) {
    try {
      const payload = this.jwtService.verify<JwtPayload>(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
      });

      const newPayload = { sub: payload.sub, email: payload.email };

      const newAccessToken = this.jwtService.sign(newPayload);
      const newRefreshToken = this.jwtService.sign(
        { ...newPayload, jti: randomUUID() },
        {
          secret: process.env.JWT_REFRESH_SECRET,
          expiresIn: REFRESH_EXPIRES_IN,
        },
      );

      const rotation = await this.prisma.user.updateMany({
        where: {
          id: payload.sub,
          refreshToken: this.digestRefreshToken(refreshToken),
        },
        data: {
          refreshToken: this.digestRefreshToken(newRefreshToken),
        },
      });

      if (rotation.count === 0) {
        throw new UnauthorizedException('Invalid refresh token');
      }

      return {
        access_token: newAccessToken,
        refresh_token: newRefreshToken,
      };
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }
  }

  async logout(userId: number) {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        refreshToken: null,
      },
    });

    return { message: 'Logged out successfully' };
  }

  async validateActiveSession(id: number): Promise<Actor> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        role: true,
        refreshToken: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid token');
    }

    if (!user.refreshToken) {
      throw new UnauthorizedException('Session expired');
    }

    return {
      id: user.id,
      email: user.email,
      role: user.role,
    };
  }

  private digestRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
