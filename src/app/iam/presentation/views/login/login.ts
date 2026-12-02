import { CommonModule } from '@angular/common';
import { Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { ActivatedRoute, Router } from '@angular/router';
import { LanguageService } from '../../../../shared/infrastructure/language.service';
import { NotificationToastService } from '../../../../shared/infrastructure/notification-toast.service';
import { extractProblemMessage } from '../../../../shared/infrastructure/problem-detail.util';
import { ThemeService } from '../../../../shared/infrastructure/theme.service';
import { LanguageSwitcher } from '../../../../shared/presentation/components/language-switcher/language-switcher';
import { IamService } from '../../../infrastructure/iam.service';

interface QuickCredential {
  labelEs: string;
  labelEn: string;
  role: string;
  email: string;
  password: string;
}

const DEMO_CREDENTIALS: readonly QuickCredential[] = [
  {
    labelEs: 'Trabajador · Jorge Huamán',
    labelEn: 'Worker · Jorge Huamán',
    role: 'WORKER',
    email: 'jorge.huaman@noxway.pe',
    password: 'NoxwayPreview!2026',
  },
  {
    labelEs: 'Contacto · Rosa Paredes',
    labelEn: 'Companion · Rosa Paredes',
    role: 'TRUSTED_CONTACT',
    email: 'rosa.paredes@noxway.pe',
    password: 'NoxwayPreview!2026',
  },
  {
    labelEs: 'Admin · Moderador',
    labelEn: 'Admin · Moderator',
    role: 'ADMIN',
    email: 'admin@noxway.test',
    password: 'NoxwayAdmin!2026',
  },
];

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [CommonModule, FormsModule, MatButtonModule, MatIconModule, LanguageSwitcher],
  templateUrl: './login.html',
  styleUrl: './login.css',
})
export class Login implements OnInit {
  private readonly iam = inject(IamService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly toast = inject(NotificationToastService);
  readonly languageService = inject(LanguageService);
  readonly themeService = inject(ThemeService);

  readonly demoAccounts = DEMO_CREDENTIALS;
  readonly mode = signal<'signin' | 'signup' | 'reset'>('signin');
  readonly submitting = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly showPassword = signal(false);
  readonly resetTokenIssued = signal<string | null>(null);

  // Sign-in form
  signInEmail = '';
  signInPassword = '';

  // Sign-up form
  signUpFullName = '';
  signUpEmail = '';
  signUpPhone = '+51';
  signUpRole: 'WORKER' | 'TRUSTED_CONTACT' = 'WORKER';
  signUpShiftType: 'NIGHT' | 'DAY' | 'ROTATING' = 'NIGHT';
  signUpShiftStart = '22:00';
  signUpShiftEnd = '06:00';
  signUpPassword = '';

  // Password recovery form
  resetEmail = '';
  resetToken = '';
  resetNewPassword = '';

  ngOnInit(): void {
    const initialMode = this.route.snapshot.data['mode'];
    if (initialMode === 'signup') {
      this.mode.set('signup');
    }
    this.iam.loadStatus().subscribe();
  }

  switchMode(next: 'signin' | 'signup' | 'reset'): void {
    this.mode.set(next);
    this.errorMessage.set(null);
  }

  fillDemoCredentials(cred: QuickCredential): void {
    this.mode.set('signin');
    this.errorMessage.set(null);
    this.signInEmail = cred.email;
    this.signInPassword = cred.password;
  }

  submitSignIn(): void {
    if (!this.signInEmail.trim() || !this.signInPassword) {
      this.errorMessage.set(
        this.languageService.ui('Ingresa tu correo electrónico y contraseña.'),
      );
      return;
    }

    this.submitting.set(true);
    this.errorMessage.set(null);

    this.iam
      .signIn({
        email: this.signInEmail.trim(),
        password: this.signInPassword,
      })
      .subscribe({
        next: (session) => {
          this.submitting.set(false);
          this.toast.success(
            `${this.languageService.ui('Bienvenido')}, ${session.fullName || session.email}`,
          );
          void this.router.navigateByUrl(this.iam.defaultRouteForRole(session.role));
        },
        error: (err) => {
          this.submitting.set(false);
          const msg = extractProblemMessage(
            err,
            this.languageService.ui('El correo o la contraseña son incorrectos.'),
          );
          this.errorMessage.set(msg);
          this.toast.error(msg);
        },
      });
  }

  submitSignUp(): void {
    if (
      !this.signUpFullName.trim() ||
      !this.signUpEmail.trim() ||
      !this.signUpPhone.trim() ||
      this.signUpPassword.length < 8
    ) {
      this.errorMessage.set(
        this.languageService.ui(
          'Completa todos los campos. La contraseña debe tener al menos 8 caracteres.',
        ),
      );
      return;
    }

    this.submitting.set(true);
    this.errorMessage.set(null);

    this.iam
      .signUp({
        email: this.signUpEmail.trim(),
        password: this.signUpPassword,
        fullName: this.signUpFullName.trim(),
        phone: this.signUpPhone.trim(),
        role: this.signUpRole,
        shiftType: this.signUpRole === 'WORKER' ? this.signUpShiftType : undefined,
        shiftStart: this.signUpRole === 'WORKER' ? this.signUpShiftStart : undefined,
        shiftEnd: this.signUpRole === 'WORKER' ? this.signUpShiftEnd : undefined,
        timeZone: 'America/Lima',
      })
      .subscribe({
        next: (session) => {
          this.submitting.set(false);
          this.toast.success(
            this.languageService.ui('Cuenta creada e iniciada correctamente.'),
          );
          void this.router.navigateByUrl(this.iam.defaultRouteForRole(session.role));
        },
        error: (err) => {
          this.submitting.set(false);
          const msg = extractProblemMessage(
            err,
            this.languageService.ui('No se pudo registrar la cuenta.'),
          );
          this.errorMessage.set(msg);
          this.toast.error(msg);
        },
      });
  }

  submitPasswordResetRequest(): void {
    if (!this.resetEmail.trim()) {
      this.errorMessage.set(this.languageService.ui('Ingresa el correo de tu cuenta.'));
      return;
    }

    this.submitting.set(true);
    this.errorMessage.set(null);

    this.iam.requestPasswordReset(this.resetEmail.trim()).subscribe({
      next: (res) => {
        this.submitting.set(false);
        this.resetTokenIssued.set(res.resetToken ?? null);
        if (res.resetToken) {
          this.resetToken = res.resetToken;
        }
        this.toast.info(res.message);
      },
      error: (err) => {
        this.submitting.set(false);
        const msg = extractProblemMessage(
          err,
          this.languageService.ui('No se pudo generar el token de recuperación.'),
        );
        this.errorMessage.set(msg);
      },
    });
  }

  submitPasswordResetConfirm(): void {
    if (!this.resetToken.trim() || this.resetNewPassword.length < 8) {
      this.errorMessage.set(
        this.languageService.ui(
          'Ingresa el token recibido y una nueva contraseña de al menos 8 caracteres.',
        ),
      );
      return;
    }

    this.submitting.set(true);
    this.errorMessage.set(null);

    this.iam
      .confirmPasswordReset(this.resetToken.trim(), this.resetNewPassword)
      .subscribe({
        next: () => {
          this.submitting.set(false);
          this.toast.success(
            this.languageService.ui('Contraseña actualizada. Ya puedes iniciar sesión.'),
          );
          this.signInEmail = this.resetEmail.trim();
          this.signInPassword = '';
          this.resetToken = '';
          this.resetNewPassword = '';
          this.resetTokenIssued.set(null);
          this.mode.set('signin');
        },
        error: (err) => {
          this.submitting.set(false);
          const msg = extractProblemMessage(
            err,
            this.languageService.ui('El token es inválido o ha expirado.'),
          );
          this.errorMessage.set(msg);
        },
      });
  }
}
