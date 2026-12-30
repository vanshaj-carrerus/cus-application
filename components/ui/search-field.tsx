import { Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "./input";

export function SearchField({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { "aria-label": string }) {
  return (
    <div className={cn("relative w-full max-w-sm", className)}>
      <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-slate-400" />
      <Input type="search" className="pl-9" {...props} />
    </div>
  );
}
