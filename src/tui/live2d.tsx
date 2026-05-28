import React, { useEffect, useRef, useState } from "react";
import { Box, Text } from "ink";
import { Live2DModel } from "pixi-live2d-display";
import { getActivePersona } from "../services/persona.js";

interface Live2DCharacterProps {
  width?: number;
  height?: number;
}

// Live2D model cache
const modelCache: Map<string, Live2DModel> = new Map();

export const Live2DCharacter: React.FC<Live2DCharacterProps> = ({
  width = 300,
  height = 400,
}) => {
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const modelRef = useRef<Live2DModel | null>(null);

  useEffect(() => {
    let mounted = true;

    async function loadModel() {
      const persona = getActivePersona();
      if (!persona?.live2d_model) {
        setError("No active persona with Live2D model configured");
        setIsLoading(false);
        return;
      }

      const modelPath = persona.live2d_model;

      // Check cache first
      if (modelCache.has(modelPath)) {
        const cachedModel = modelCache.get(modelPath)!;
        if (mounted) {
          modelRef.current = cachedModel;
          setIsLoading(false);
        }
        return;
      }

      try {
        setIsLoading(true);
        const model = await Live2DModel.from(modelPath, {
          autoInteract: true,
        });

        if (!mounted) {
          model.destroy();
          return;
        }

        modelCache.set(modelPath, model);
        modelRef.current = model;
        setIsLoading(false);
      } catch (err) {
        if (mounted) {
          setError(`Failed to load model: ${err}`);
          setIsLoading(false);
        }
      }
    }

    loadModel();

    return () => {
      mounted = false;
      if (modelRef.current) {
        // Don't destroy cached models
        modelRef.current = null;
      }
    };
  }, []);

  if (isLoading) {
    return (
      <Box justifyContent="center" alignItems="center">
        <Text>Loading Live2D model...</Text>
      </Box>
    );
  }

  if (error) {
    return (
      <Box justifyContent="center" alignItems="center">
        <Text color="red">{error}</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" alignItems="center">
      <Text dimColor>Live2D Character</Text>
      <Box
        borderStyle="round"
        borderColor="cyan"
        width={width / 8}
        height={height / 12}
      >
        {/* Canvas will be rendered by PIXI outside React tree */}
        {/* This box serves as a placeholder in the TUI layout */}
      </Box>
    </Box>
  );
};

export default Live2DCharacter;