// Minimal direct TLS SMTP client for Gmail on port 465 (zero dependencies).
// Uses Deno.connectTls directly against smtp.gmail.com:465.

function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function base64Encode(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function dotStuff(text: string): string {
  return text.replace(/\r?\n/g, "\r\n").replace(/(^|\r\n)\./g, "$1..");
}

async function readResponse(reader: ReadableStreamDefaultReader<Uint8Array>, buffer: { rest: string }): Promise<{ code: number; text: string }> {
  const decoder = new TextDecoder();
  let full = "";

  while (true) {
    let idx = buffer.rest.indexOf("\r\n");
    while (idx === -1) {
      const { value, done } = await reader.read();
      if (done) {
        throw new Error("SMTP connection closed unexpectedly.");
      }
      buffer.rest += decoder.decode(value, { stream: true });
      idx = buffer.rest.indexOf("\r\n");
    }

    const line = buffer.rest.slice(0, idx);
    buffer.rest = buffer.rest.slice(idx + 2);
    full += line + "\n";

    // Final line of SMTP reply has a space after the 3-digit status code (e.g. "250 OK")
    if (/^\d{3} /.test(line)) {
      return { code: Number(line.slice(0, 3)), text: full.trim() };
    }
  }
}

export async function sendGmailSmtp({
  user,
  appPassword,
  to,
  subject,
  textBody,
}: {
  user: string;
  appPassword: string;
  to: string;
  subject: string;
  textBody: string;
}): Promise<void> {
  const cleanUser = sanitizeHeader(user);
  const cleanTo = sanitizeHeader(to);
  const cleanSubject = sanitizeHeader(subject);
  const cleanPassword = appPassword.replace(/\s+/g, "");

  const conn = await Deno.connectTls({
    hostname: "smtp.gmail.com",
    port: 465,
  });

  const writer = conn.writable.getWriter();
  const reader = conn.readable.getReader();
  const encoder = new TextEncoder();
  const buffer = { rest: "" };

  async function sendLine(line: string) {
    await writer.write(encoder.encode(line + "\r\n"));
  }

  async function expect(cmd: string | null, okCodes: number[]) {
    if (cmd !== null) {
      await sendLine(cmd);
    }
    const res = await readResponse(reader, buffer);
    if (!okCodes.includes(res.code)) {
      throw new Error(`SMTP error (${res.code}): ${res.text}`);
    }
    return res;
  }

  try {
    await expect(null, [220]);
    await expect("EHLO chess-team.local", [250]);
    await expect("AUTH LOGIN", [334]);
    await expect(base64Encode(cleanUser), [334]);
    await expect(base64Encode(cleanPassword), [235]);
    await expect(`MAIL FROM:<${cleanUser}>`, [250]);
    await expect(`RCPT TO:<${cleanTo}>`, [250, 251]);
    await expect("DATA", [354]);

    const dateHeader = new Date().toUTCString();
    const message = [
      `From: ETEI Chess Team <${cleanUser}>`,
      `To: <${cleanTo}>`,
      `Subject: ${cleanSubject}`,
      `Date: ${dateHeader}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      dotStuff(textBody),
      ".",
    ].join("\r\n");

    await writer.write(encoder.encode(message + "\r\n"));
    const dataRes = await readResponse(reader, buffer);
    if (dataRes.code !== 250) {
      throw new Error(`SMTP DATA rejected (${dataRes.code}): ${dataRes.text}`);
    }

    try {
      await sendLine("QUIT");
    } catch {
      // Ignore quit close errors
    }
  } finally {
    try {
      writer.releaseLock();
    } catch {
      // ignore
    }
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
    try {
      conn.close();
    } catch {
      // ignore
    }
  }
}
