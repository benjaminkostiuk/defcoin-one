import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { login } from "@/client/sdk.gen";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { loginErrorMessage } from "@/features/auth/loginErrorMessage";
import { safeRedirect } from "@/features/auth/safeRedirect";
import { sessionOptions } from "@/features/auth/session";
import { z } from "@/lib/zod";

const schema = z.object({
  password: z.string().min(1, "Enter your password.").max(1024, "That password is too long."),
});

export function LoginPage() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { redirect } = useSearch({ from: "/login" });
  const [failure, setFailure] = useState<string | null>(null);
  const form = useForm({ resolver: zodResolver(schema), defaultValues: { password: "" } });
  const { errors, isSubmitting } = form.formState;

  // Calls the client directly rather than through a mutation, so the password is never
  // kept in the query cache.
  const submit = form.handleSubmit(async ({ password }) => {
    setFailure(null);
    try {
      await login({ body: { password }, throwOnError: true });
      queryClient.clear();
      // Proves the browser kept the cookie before leaving this page.
      await queryClient.fetchQuery(sessionOptions());
    } catch (error) {
      setFailure(loginErrorMessage(error));
      form.reset();
      form.setFocus("password");
      return;
    }
    router.history.push(safeRedirect(redirect));
  });

  return (
    <main className="flex min-h-svh items-center justify-center bg-muted p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <h1 className="font-heading font-semibold text-xl">DefCoin One</h1>
          <CardDescription>Enter your password to continue.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} noValidate>
            <FieldGroup>
              {failure && (
                <Alert variant="destructive">
                  <AlertDescription>{failure}</AlertDescription>
                </Alert>
              )}
              {/* Lets password managers save the entry; the app has a single user. */}
              <input
                type="text"
                name="username"
                autoComplete="username"
                value="defcoin"
                readOnly
                hidden
              />
              <Field data-invalid={!!errors.password}>
                <FieldLabel htmlFor="password">Password</FieldLabel>
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  aria-invalid={!!errors.password}
                  {...form.register("password")}
                />
                <FieldError errors={[errors.password]} />
              </Field>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? "Logging in…" : "Log in"}
              </Button>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
