import { useState } from "react";
import { Button } from "@/components/ui/button";

export function App() {
  const [count, setCount] = useState(0);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4">
      <h1 className="font-semibold text-3xl">Hello, DefCoin One</h1>
      <Button onClick={() => setCount((n) => n + 1)}>Clicked {count} times</Button>
    </main>
  );
}
