import type { TestingLibraryMatchers } from "@testing-library/jest-dom/matchers";
import "vite-plus/test";

declare module "vite-plus/test" {
  interface Matchers<
    R extends void | Promise<void> = void | Promise<void>,
    T = unknown,
  > extends TestingLibraryMatchers<T, R> {}
}
