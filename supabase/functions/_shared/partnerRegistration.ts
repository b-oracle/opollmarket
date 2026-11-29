type SignupAuth = {
  signUp(credentials: { email: string; password: string; options: { emailRedirectTo: string; data?: Record<string, string> } }): PromiseLike<{
    error: { message?: string } | null;
  }>;
};

// This accepts only an ordinary signup client, never the admin user API.
export async function registerPartnerAccount(auth: SignupAuth, input: unknown, signupTicket?: string) {
  if (!input || typeof input !== "object") throw new Error("Invalid registration details");
  const { email, password } = input as Record<string, unknown>;
  if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    throw new Error("Invalid email format");
  }
  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    throw new Error("Password must be between 8 and 128 characters");
  }
  const { error } = await auth.signUp({
    email: email.trim().toLowerCase(),
    password,
    options: signupTicket
      ? { emailRedirectTo: "https://opoll.org/", data: { signup_ticket: signupTicket } }
      : { emailRedirectTo: "https://opoll.org/" },
  });
  if (error) throw new Error("Unable to register. Check your email address and password and try again.");
  // Never forward users or sessions, including for duplicate signup requests.
  return {
    verification_required: true,
    message: "Check your email to verify your account, then sign in with your email and password.",
  };
}