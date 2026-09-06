/**
 * @license
 * Copyright 2025 upstream (upstream.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * INTEGRATION(a12): Stub for upload state hook.
 * TODO: Implement actual upload state functionality.
 */

import { useState } from 'react';

export function useUploadState() {
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);

  return {
    uploading,
    progress,
    setUploading,
    setProgress,
  };
}
