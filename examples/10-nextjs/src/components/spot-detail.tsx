"use client";
// The server sends either the spot or its declared not-found error on the first paint.
import { useResultMutation, useResultQuery } from "result-rpc/react";
import Link from "next/link";
import { client } from "../client";
import { DetailSkeleton } from "./skeleton";

export const SpotDetail = ({ id }: { id: string }) => {
  const spot = useResultQuery(client.spots.byId, { id }, { staleTime: 60_000 });
  const like = useResultMutation(client.spots.like);

  if (spot.state === "pending") return <DetailSkeleton />;
  if (spot.state === "failure") {
    return (
      <div className="card">
        <p className="error">
          {spot.error._tag === "spot/not-found"
            ? `No spot with id "${id}".`
            : `Failed: ${spot.error._tag}`}
        </p>
        <Link href="/">← Back to the feed</Link>
      </div>
    );
  }

  return (
    <div className="card detail" data-testid="detail">
      <div className="card-head">
        <h1>{spot.value.name}</h1>
        <button
          className="like"
          disabled={like.state === "pending"}
          onClick={() => like.mutate({ id: spot.value.id })}
        >
          ♥ {spot.value.likes}
        </button>
      </div>
      <span className="badge">{spot.value.city}</span>
      <p className="card-body">{spot.value.description}</p>
      <Link href="/">← Back to the feed</Link>
    </div>
  );
};
