import { Inject, Injectable, Logger } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { CONFIG, type Config } from '../config.js';

/** Optional: without SMTP_URL nothing is sent and the caller tells the user to share the link. */
@Injectable()
export class Mailer {
  private readonly log = new Logger('Mailer');
  private readonly transport: Transporter | null;
  constructor(@Inject(CONFIG) private readonly config: Config) {
    this.transport = config.SMTP_URL ? createTransport(config.SMTP_URL) : null;
  }
  async send(to: string, subject: string, text: string): Promise<boolean> {
    if (!this.transport) return false;
    try {
      await this.transport.sendMail({ from: this.config.MAIL_FROM, to: { name: '', address: to }, subject: subject.replace(/[\r\n]+/g, ' '), text });
      return true;
    } catch (e) {
      this.log.error(`Sending mail failed: ${(e as Error).message}`);
      return false;
    }
  }
}
