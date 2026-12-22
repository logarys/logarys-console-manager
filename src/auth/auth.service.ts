import { Injectable, UnauthorizedException } from "@nestjs/common";
import { PasswordService } from "./password.service.js";
import { randomUUID } from "node:crypto";
import { JwtService, JwtUserPayload } from "./jwt.service.js";
import { UsersService } from "../users/users.service.js";
import { toSafeUser } from "../users/user.entity.js";

export interface LoginDto {
  email: string;
  password: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
  ) {}

  async logout(user: JwtUserPayload) {
    await this.usersService.closeSession(user.sub, user.sid);
  }

  async login(dto: LoginDto) {
    if (typeof dto?.email !== "string" || typeof dto?.password !== "string" || dto.password.length > 1024) {
      throw new UnauthorizedException("Invalid credentials");
    }
    const user = await this.usersService.findByEmail(dto.email);

    if (!user || !user.isEnabled) {
      throw new UnauthorizedException("Invalid credentials");
    }

    const validPassword = await PasswordService.verify(dto.password, user.password);

    if (!validPassword) {
      throw new UnauthorizedException("Invalid credentials");
    }

    const sid = randomUUID();
    if (!(await this.usersService.openSession(user, sid))) {
      throw new UnauthorizedException("Sign in again");
    }
    return {
      accessToken: this.jwtService.sign({
        sub: user.id,
        sid,
        email: user.email,
        isAdmin: user.isAdmin,
      }),
      user: toSafeUser(user),
    };
  }
}
