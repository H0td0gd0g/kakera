import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCMakeProblems } from '../server/cmake.ts';

test('mistakes in CMakeLists.txt keep their place', () => {
  const log = `-- The C compiler identification is GNU
CMake Error at CMakeLists.txt:5 (add_executable):
  Cannot find source file:

    gone.c


CMake Warning (dev) at sub/CMakeLists.txt:2 (foo):
  Old way.

-- Configuring incomplete, errors occurred!
`;
  assert.deepEqual(readCMakeProblems(log), [
    { path: 'CMakeLists.txt', line: 5, column: 1, severity: 'error', message: 'Cannot find source file: gone.c' },
    { path: 'sub/CMakeLists.txt', line: 2, column: 1, severity: 'warning', message: 'Old way.' },
  ]);
});
