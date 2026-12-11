# A picture being made is a step a client can hold the picture's place for

- **PR:** #PR
- **Rules:** 58 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

A turn that ran `sylo image make` showed no step: a picture takes 20 to 90 seconds, and the person saw the typing dots until the picture landed under the turn's next message. The command is now a step a person recognizes (rule 57), of kind `other`, with one of three fixed labels by the shape the picture is drawn in: `Making a picture` (square, and a call that names no shape), `Making a wide picture` and `Making a tall picture`. The label never holds the words the picture is made from, which are the person's content (rule 914). A client may read the label to hold the picture's place in that shape while the step runs, and until the picture comes under the turn's next message (rule 911); a step that fails made no picture. A task's step for the same command says the same words. `PICTURE_STEP_LABELS` and `pictureStepShape` in `client/frames.ts` are the one source of the labels. A client that reads no label shows the step as any other. No frame or field changes.
