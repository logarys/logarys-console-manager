import { Body, Controller, ForbiddenException, Header, Headers, Post, Req, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { Public } from "./auth.decorator.js";
import { AuthService, LoginDto } from "./auth.service.js";
import { JwtService, JwtUserPayload } from "./jwt.service.js";

function sessionCookie(value: string, ttl: number) {
  const local = process.env.NODE_ENV !== "production" && process.env.SESSION_COOKIE_SECURE === "false";
  return "logarys_session=" + value + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + ttl + (local ? "" : "; Secure");
}

@Controller("auth")
export class AuthController {
  constructor(private readonly authService: AuthService, private readonly jwt: JwtService) {}

  @Public()
  @Post("login")
  @Header("Cache-Control", "no-store")
  login(@Body() body: LoginDto) {
    return this.authService.login(body);
  }

  @Public()
  @Post("session")
  @Header("Cache-Control", "no-store")
  async session(@Body() body: LoginDto, @Headers("x-logarys-ui") ui: string,
    @Res({ passthrough: true }) res: ServerResponse) {
    if (ui !== "1") throw new ForbiddenException();
    const { user, accessToken } = await this.authService.login(body);
    res.setHeader("Set-Cookie", sessionCookie(accessToken, this.jwt.expiresInSeconds));
    return { user };
  }

  @Post("logout")
  async logout(@Req() req: { user: JwtUserPayload }, @Res({ passthrough: true }) res: ServerResponse) {
    await this.authService.logout(req.user);
    res.setHeader("Set-Cookie", sessionCookie("", 0));
    return { loggedOut: true };
  }
}
