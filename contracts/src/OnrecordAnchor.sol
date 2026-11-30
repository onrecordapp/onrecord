// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title OnrecordAnchor
/// @notice Stores the hourly digest of the Onrecord public record. Each digest
///         chains the previous one, so anchoring the latest digest commits to
///         the whole history before it.
contract OnrecordAnchor {
    address public owner;
    address public poster;
    uint64 public lastHour;
    uint256 public anchors;
    mapping(uint64 => bytes32) public digestOf;

    event Anchored(uint64 indexed hour, bytes32 digest, uint32 count, bytes32 root);
    event PosterSet(address indexed poster);
    event OwnerSet(address indexed owner);

    error NotAllowed();
    error HourNotAfterLast();
    error ZeroDigest();
    error ZeroAddress();

    constructor(address initialPoster) {
        owner = msg.sender;
        poster = initialPoster == address(0) ? msg.sender : initialPoster;
        emit OwnerSet(msg.sender);
        emit PosterSet(poster);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotAllowed();
        _;
    }

    /// @param hour   unix time / 3600 of the closed hour
    /// @param digest sha256(prev:hour:count:root) as published at /api/v1/digests
    /// @param count  number of records in that hour
    /// @param root   sha256 of the record hashes of that hour
    function anchor(uint64 hour, bytes32 digest, uint32 count, bytes32 root) external {
        if (msg.sender != poster && msg.sender != owner) revert NotAllowed();
        if (digest == bytes32(0)) revert ZeroDigest();
        if (hour <= lastHour) revert HourNotAfterLast();
        lastHour = hour;
        digestOf[hour] = digest;
        unchecked { anchors++; }
        emit Anchored(hour, digest, count, root);
    }

    function setPoster(address newPoster) external onlyOwner {
        if (newPoster == address(0)) revert ZeroAddress();
        poster = newPoster;
        emit PosterSet(newPoster);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        owner = newOwner;
        emit OwnerSet(newOwner);
    }
}
